import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { YouTrackClient } from './you-track.client.js';

/**
 * A project of a fictional tracker with its fields
 *
 * @type {readonly unknown[]}
 */
const PROJECTS: readonly unknown[] = [
  { id: '0-1', shortName: 'BLOG', customFields: [] },
  {
    id: '0-7',
    shortName: 'SHOP',
    customFields: [
      { field: { name: 'Fingerprint', fieldType: { id: 'string' } } },
      { field: { name: 'Stage', fieldType: { id: 'state[1]' } } },
      { field: { name: 'Owners', fieldType: { id: 'user[*]' } } }
    ]
  }
];

/**
 * The address a call to `fetch` went to; the client always passes a string
 *
 * @param {Parameters<typeof fetch>[0] | undefined} input
 *
 * @returns {string}
 */
function urlOf(input: Parameters<typeof fetch>[0] | undefined): string {
  return typeof input === 'string' ? input : '';
}

/**
 * The JSON body a call to `fetch` sent; the client always sends a string
 *
 * @param {RequestInit} init
 *
 * @returns {unknown}
 */
function bodyOf(init: RequestInit): unknown {
  return typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
}

/**
 * A JSON answer of YouTrack
 *
 * @param {unknown} body
 * @param {number} status
 *
 * @returns {Response}
 */
function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('YouTrackClient (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: YouTrackClient;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(async () => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({ YOUTRACK_URL: 'https://tracker.example', YOUTRACK_TOKEN: 'fake-token', HTTP_TIMEOUT_MS: 5000 })
    );
    moduleFixture = await Test.createTestingModule({
      providers: [YouTrackClient, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(YouTrackClient);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await moduleFixture.close();
  });

  /**
   * URL and options of a call to `fetch`
   *
   * @param {number} index
   *
   * @returns {[string, RequestInit]}
   */
  function call(index: number): [string, RequestInit] {
    const [url, init] = fetchMock.mock.calls[index] ?? [];

    return [urlOf(url), init ?? {}];
  }

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('findFirst', () => {
    it('should search inside the project and give the readable id', async () => {
      fetchMock.mockResolvedValue(answer([{ idReadable: 'SHOP-12' }]));

      expect(await subjectUnderTest.findFirst('SHOP', '{Fingerprint}: a1b2')).toBe('SHOP-12');

      const [url, init] = call(0);

      expect(new URL(url).searchParams.get('query')).toBe('project: {SHOP} {Fingerprint}: a1b2');
      expect(init.headers).toMatchObject({ Authorization: 'Bearer fake-token' });
    });

    it('should give nothing when nothing is found', async () => {
      fetchMock.mockResolvedValue(answer([]));

      expect(await subjectUnderTest.findFirst('SHOP', 'x')).toBeUndefined();
    });
  });

  describe('createIssue', () => {
    it('should send the fields by the type of the project field and the tags', async () => {
      fetchMock.mockResolvedValueOnce(answer(PROJECTS)).mockResolvedValueOnce(answer({ idReadable: 'SHOP-13' }));

      const id = await subjectUnderTest.createIssue({
        project: 'SHOP',
        summary: '[shop] Payment fails',
        description: 'text',
        fields: { Fingerprint: 'a1b2', Stage: 'Backlog' },
        tagIds: ['6-1', '6-2']
      });
      const [url, init] = call(1);

      expect(id).toBe('SHOP-13');
      expect(url).toBe('https://tracker.example/api/issues?fields=idReadable');
      expect(bodyOf(init)).toEqual({
        project: { id: '0-7' },
        summary: '[shop] Payment fails',
        description: 'text',
        customFields: [
          { name: 'Fingerprint', $type: 'SimpleIssueCustomField', value: 'a1b2' },
          { name: 'Stage', $type: 'StateIssueCustomField', value: { name: 'Backlog' } }
        ],
        tags: [{ id: '6-1' }, { id: '6-2' }]
      });
    });

    it('should look the project up only once', async () => {
      fetchMock.mockImplementation(input =>
        Promise.resolve(urlOf(input).includes('/admin/projects') ? answer(PROJECTS) : answer({ idReadable: 'SHOP-1' }))
      );

      await subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: {}, tagIds: [] });
      await subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: {}, tagIds: [] });

      expect(fetchMock.mock.calls.filter(([input]) => urlOf(input).includes('/admin/projects'))).toHaveLength(1);
    });

    it('should refuse a field the project lacks or the watcher cannot set', async () => {
      fetchMock.mockResolvedValue(answer(PROJECTS));

      await expect(
        subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: { Owners: 'x' }, tagIds: [] })
      ).rejects.toThrow('The field Owners of SHOP is missing or of a type the watcher cannot set (user[*])');
    });

    it('should refuse a project the token does not see, and look it up again next time', async () => {
      fetchMock.mockResolvedValue(answer(PROJECTS));

      await expect(subjectUnderTest.findProject('NOPE')).rejects.toThrow('The token sees no YouTrack project NOPE');
      await expect(subjectUnderTest.findProject('NOPE')).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('createComment', () => {
    it('should post the text to the ticket', async () => {
      fetchMock.mockResolvedValue(answer({ id: '4-1' }));

      await subjectUnderTest.createComment('SHOP-12', 'Seen 3 more times');

      const [url, init] = call(0);

      expect(url).toBe('https://tracker.example/api/issues/SHOP-12/comments?fields=id');
      expect(init.method).toBe('POST');
      expect(bodyOf(init)).toEqual({ text: 'Seen 3 more times' });
    });

    it('should fail on a refusal, naming the status and the path without the query', async () => {
      fetchMock.mockResolvedValue(answer({ error: 'forbidden' }, 403));

      await expect(subjectUnderTest.createComment('SHOP-12', 'x')).rejects.toThrow(
        'YouTrack answered 403 to POST /api/issues/SHOP-12/comments'
      );
    });
  });

  describe('findTagIds', () => {
    it('should give the ids of the tags', async () => {
      fetchMock.mockResolvedValue(
        answer([
          { id: '6-1', name: 'autofix' },
          { id: '6-2', name: 'code bug' }
        ])
      );

      expect(await subjectUnderTest.findTagIds()).toEqual(new Set(['6-1', '6-2']));
    });
  });

  describe('linkOf', () => {
    it('should link to the ticket on the tracker', () => {
      expect(subjectUnderTest.linkOf('SHOP-12')).toBe('https://tracker.example/issue/SHOP-12');
    });
  });
});
