import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { GitHubClient } from './git-hub.client.js';

/**
 * The repository of the fictional target
 *
 * @type {{ owner: string, repo: string }}
 */
const REPOSITORY = { owner: 'acme', repo: 'shop' };

/**
 * A pull request to open
 *
 * @type {{ title: string, head: string, base: string, body: string, draft: boolean }}
 */
const NEW_PULL_REQUEST = { title: 'fix(order): keep the total', head: 'fix/shop-12-a', base: 'main', body: 'Why.', draft: false };

/**
 * A pull request as GitHub sends it
 *
 * @param {Record<string, unknown>} changes
 *
 * @returns {Record<string, unknown>}
 */
function pullRequest(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { number: 7, html_url: 'https://github.com/acme/shop/pull/7', state: 'open', merged_at: null, draft: false, ...changes };
}

/**
 * A JSON answer of GitHub
 *
 * @param {unknown} body
 * @param {number} status
 *
 * @returns {Response}
 */
function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('GitHubClient (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: GitHubClient;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  /**
   * Build the client with the given variables
   *
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<void>}
   */
  async function build(variables: Readonly<Record<string, unknown>>): Promise<void> {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey(variables));
    moduleFixture = await Test.createTestingModule({
      providers: [GitHubClient, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(GitHubClient);
  }

  /**
   * URL and options of a call to `fetch`
   *
   * @param {number} index
   *
   * @returns {[string, RequestInit]}
   */
  function call(index: number): [string, RequestInit] {
    const [url, init] = fetchMock.mock.calls[index] ?? [];

    return [typeof url === 'string' ? url : '', init ?? {}];
  }

  beforeEach(async () => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await build({ GITHUB_TOKEN: 'fake-github-token', HTTP_TIMEOUT_MS: 5000 });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should send the token, the media type and the version of the API, limited in time', async () => {
    fetchMock.mockResolvedValue(answer({ full_name: 'acme/shop' }));

    await subjectUnderTest.findRepository(REPOSITORY);

    const [url, init] = call(0);

    expect(url).toBe('https://api.github.com/repos/acme/shop');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer fake-github-token',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10'
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('should refuse to call GitHub without GITHUB_TOKEN', async () => {
    await moduleFixture.close();
    await build({ HTTP_TIMEOUT_MS: 5000 });

    await expect(subjectUnderTest.findRepository(REPOSITORY)).rejects.toThrow('GITHUB_TOKEN is not set');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should name the status and the path when the token does not see the repository', async () => {
    fetchMock.mockResolvedValue(answer({ message: 'Not Found' }, 404));

    await expect(subjectUnderTest.findRepository(REPOSITORY)).rejects.toThrow('GitHub answered 404 to GET /repos/acme/shop');
  });

  describe('createPullRequest', () => {
    it('should post the pull request and give its number, address and state', async () => {
      fetchMock.mockResolvedValue(answer(pullRequest(), 201));

      expect(await subjectUnderTest.createPullRequest(REPOSITORY, NEW_PULL_REQUEST)).toEqual({
        number: 7,
        url: 'https://github.com/acme/shop/pull/7',
        isOpen: true,
        mergedAt: undefined
      });

      const [url, init] = call(0);

      expect(url).toBe('https://api.github.com/repos/acme/shop/pulls');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual(NEW_PULL_REQUEST);
    });

    it('should give the open pull request of the branch when GitHub refuses a second one', async () => {
      fetchMock
        .mockResolvedValueOnce(answer({ message: 'Validation Failed' }, 422))
        .mockResolvedValueOnce(answer([pullRequest({ number: 5 })]));

      expect((await subjectUnderTest.createPullRequest(REPOSITORY, NEW_PULL_REQUEST)).number).toBe(5);
      expect(call(1)[0]).toBe('https://api.github.com/repos/acme/shop/pulls?state=open&head=acme%3Afix%2Fshop-12-a');
    });

    it('should fail on a refusal when no pull request of the branch is open', async () => {
      fetchMock.mockResolvedValueOnce(answer({ message: 'Validation Failed' }, 422)).mockResolvedValueOnce(answer([]));

      await expect(subjectUnderTest.createPullRequest(REPOSITORY, NEW_PULL_REQUEST)).rejects.toThrow(
        'GitHub answered 422 to POST /repos/acme/shop/pulls'
      );
    });

    it('should fail on any other refusal without searching', async () => {
      fetchMock.mockResolvedValue(answer({ message: 'Forbidden' }, 403));

      await expect(subjectUnderTest.createPullRequest(REPOSITORY, NEW_PULL_REQUEST)).rejects.toThrow(
        'GitHub answered 403 to POST /repos/acme/shop/pulls'
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('findPullRequest', () => {
    it('should tell a merged pull request by the time of its merge', async () => {
      fetchMock.mockResolvedValue(answer(pullRequest({ state: 'closed', merged_at: '2026-01-02T10:00:00Z' })));

      expect(await subjectUnderTest.findPullRequest(REPOSITORY, 7)).toEqual({
        number: 7,
        url: 'https://github.com/acme/shop/pull/7',
        isOpen: false,
        mergedAt: '2026-01-02T10:00:00Z'
      });
      expect(call(0)[0]).toBe('https://api.github.com/repos/acme/shop/pulls/7');
    });

    it('should tell a pull request closed without a merge', async () => {
      fetchMock.mockResolvedValue(answer(pullRequest({ state: 'closed' })));

      expect(await subjectUnderTest.findPullRequest(REPOSITORY, 7)).toMatchObject({ isOpen: false, mergedAt: undefined });
    });

    it('should refuse an answer of another shape', async () => {
      fetchMock.mockResolvedValue(answer({ number: 'seven' }));

      await expect(subjectUnderTest.findPullRequest(REPOSITORY, 7)).rejects.toThrow();
    });
  });

  it('should find nothing when no pull request of the branch is open', async () => {
    fetchMock.mockResolvedValue(answer([]));

    expect(await subjectUnderTest.findOpenPullRequest(REPOSITORY, 'fix/shop-12-a')).toBeUndefined();
  });
});
