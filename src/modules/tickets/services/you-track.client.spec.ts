import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { YouTrackClient } from './you-track.client.js';

/**
 * Projects of a fictional tracker, as a member of a team sees them: without their fields
 *
 * @type {readonly unknown[]}
 */
const PROJECTS: readonly unknown[] = [
  { id: '0-1', shortName: 'BLOG', customFields: [] },
  { id: '0-7', shortName: 'SHOP', customFields: [] }
];

/**
 * Custom fields of the fictional tracker with their types
 *
 * @type {readonly unknown[]}
 */
const FIELDS: readonly unknown[] = [
  { name: 'Fingerprint', fieldType: { id: 'string' } },
  { name: 'Stage', fieldType: { id: 'state[1]' } },
  { name: 'Owners', fieldType: { id: 'user[*]' } }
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

/**
 * Answer of the fictional tracker by address: its projects, its fields, or a created issue
 *
 * @param {Parameters<typeof fetch>[0]} input
 *
 * @returns {Promise<Response>}
 */
async function tracker(input: Parameters<typeof fetch>[0]): Promise<Response> {
  const url = urlOf(input);

  if (url.includes('/api/admin/projects')) {
    return Promise.resolve(answer(PROJECTS));
  }

  return Promise.resolve(url.includes('/api/admin/customFieldSettings/customFields') ? answer(FIELDS) : answer({ idReadable: 'SHOP-13' }));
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
    it('should send the fields by their type in YouTrack and the tags', async () => {
      fetchMock.mockImplementation(tracker);

      const id = await subjectUnderTest.createIssue({
        project: 'SHOP',
        summary: '[shop] Payment fails',
        description: 'text',
        fields: { Fingerprint: 'a1b2', Stage: 'Backlog' },
        tagIds: ['6-1', '6-2']
      });
      const [url, init] = call(2);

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

    it('should read the fields from the list of YouTrack, which a member of a team may read', async () => {
      fetchMock.mockImplementation(tracker);

      expect((await subjectUnderTest.findProject('SHOP')).fieldTypes.get('Stage')).toBe('state[1]');
      expect(fetchMock.mock.calls.map(([input]) => urlOf(input).split('?')[0])).toEqual([
        'https://tracker.example/api/admin/projects',
        'https://tracker.example/api/admin/customFieldSettings/customFields'
      ]);
    });

    it('should look the project up only once', async () => {
      fetchMock.mockImplementation(tracker);

      await subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: {}, tagIds: [] });
      await subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: {}, tagIds: [] });

      expect(fetchMock.mock.calls.filter(([input]) => urlOf(input).includes('/admin/projects'))).toHaveLength(1);
    });

    it('should refuse a field YouTrack lacks or the watcher cannot set', async () => {
      fetchMock.mockImplementation(tracker);

      await expect(
        subjectUnderTest.createIssue({ project: 'SHOP', summary: 's', description: 'd', fields: { Owners: 'x' }, tagIds: [] })
      ).rejects.toThrow('The field Owners is missing in YouTrack or of a type the watcher cannot set (user[*])');
    });

    it('should refuse a project the token does not see, and look it up again next time', async () => {
      fetchMock.mockImplementation(tracker);

      await expect(subjectUnderTest.findProject('NOPE')).rejects.toThrow('The token sees no YouTrack project NOPE');
      await expect(subjectUnderTest.findProject('NOPE')).rejects.toThrow();
      expect(fetchMock.mock.calls.filter(([input]) => urlOf(input).includes('/admin/projects'))).toHaveLength(2);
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

  describe('updateStage', () => {
    it('should set the field of the ticket by its type in the project', async () => {
      fetchMock.mockImplementation(tracker);

      await subjectUnderTest.updateStage('SHOP', 'SHOP-12', 'Stage', 'Develop');

      const update = fetchMock.mock.calls
        .map(([input, init]) => [urlOf(input), init ?? {}] as const)
        .find(([url]) => url.includes('/api/issues/'));

      expect(update?.[0]).toBe('https://tracker.example/api/issues/SHOP-12?fields=id');
      expect(update?.[1].method).toBe('POST');
      expect(bodyOf(update?.[1] ?? {})).toEqual({
        customFields: [{ name: 'Stage', $type: 'StateIssueCustomField', value: { name: 'Develop' } }]
      });
    });

    it('should refuse a field the project lacks', async () => {
      fetchMock.mockImplementation(tracker);

      await expect(subjectUnderTest.updateStage('SHOP', 'SHOP-12', 'Phase', 'Develop')).rejects.toThrow(
        'The field Phase is missing in YouTrack or of a type the watcher cannot set (none)'
      );
    });
  });

  describe('addTag', () => {
    it('should add the tag by its id', async () => {
      fetchMock.mockResolvedValue(answer({ id: '6-4' }));

      await subjectUnderTest.addTag('SHOP-12', '6-4');

      const [url, init] = call(0);

      expect(url).toBe('https://tracker.example/api/issues/SHOP-12/tags?fields=id');
      expect(init.method).toBe('POST');
      expect(bodyOf(init)).toEqual({ id: '6-4' });
    });
  });

  describe('removeTag', () => {
    it('should remove the tag by its id and take an empty answer', async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

      await expect(subjectUnderTest.removeTag('SHOP-12', '6-4')).resolves.toBeUndefined();

      const [url, init] = call(0);

      expect(url).toBe('https://tracker.example/api/issues/SHOP-12/tags/6-4');
      expect(init.method).toBe('DELETE');
    });

    it('should take a ticket without the tag as done', async () => {
      fetchMock.mockResolvedValue(answer({ error: 'Not Found' }, 404));

      await expect(subjectUnderTest.removeTag('SHOP-12', '6-4')).resolves.toBeUndefined();
    });

    it('should throw on any other refusal', async () => {
      fetchMock.mockResolvedValue(answer({ error: 'forbidden' }, 403));

      await expect(subjectUnderTest.removeTag('SHOP-12', '6-4')).rejects.toThrow(
        'YouTrack answered 403 to DELETE /api/issues/SHOP-12/tags/6-4'
      );
    });
  });

  describe('a missing entity outside removeTag', () => {
    it('should stay an error', async () => {
      fetchMock.mockResolvedValue(answer({ error: 'Not Found' }, 404));

      await expect(subjectUnderTest.addTag('SHOP-12', '6-4')).rejects.toThrow('YouTrack answered 404');
    });
  });

  describe('findFieldValues', () => {
    it('should give the values of the field from the bundles of its projects', async () => {
      fetchMock.mockResolvedValue(
        answer([
          {
            name: 'Stage',
            instances: [{ bundle: { values: [{ name: 'Backlog' }, { name: 'Develop' }] } }, { bundle: { values: [{ name: 'Review' }] } }]
          },
          { name: 'Priority', instances: [{ bundle: { values: [{ name: 'Major' }] } }] }
        ])
      );

      expect(await subjectUnderTest.findFieldValues('Stage')).toEqual(new Set(['Backlog', 'Develop', 'Review']));
      expect(call(0)[0]).toContain('/api/admin/customFieldSettings/customFields?fields=');
    });

    it('should give nothing when the token sees no values', async () => {
      fetchMock.mockResolvedValue(answer([{ name: 'Stage' }, { name: 'Other', instances: [{ bundle: null }] }]));

      expect(await subjectUnderTest.findFieldValues('Stage')).toEqual(new Set());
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
