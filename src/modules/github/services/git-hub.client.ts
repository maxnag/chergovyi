import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import type { IEnv } from '../../../config/env.schema.js';
import type { IGitHubRepository } from '../interfaces/git-hub-repository.interface.js';
import type { INewPullRequest, IPullRequest } from '../interfaces/pull-request.interface.js';
import { pullRequestSchema } from '../schemas/pull-request.schema.js';

/**
 * Base address of the REST API of GitHub
 *
 * @type {string}
 */
const GITHUB_API_URL = 'https://api.github.com';

/**
 * Version of the REST API the answers are read by
 *
 * @type {string}
 */
const GITHUB_API_VERSION = '2026-03-10';

/**
 * Status of a refused creation: for a pull request, most often one is already open for the branch
 *
 * @type {number}
 */
const UNPROCESSABLE = 422;

/**
 * Pull requests of a search, as GitHub sends them
 */
const pullRequestsSchema = z.array(pullRequestSchema);

/**
 * The REST API of GitHub: pull requests of fixes. The token stays here: neither git, nor a command of a target, nor
 * the agent ever gets it
 */
@Injectable()
export class GitHubClient {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Check that the token sees a repository
   *
   * @param {IGitHubRepository} repository
   *
   * @throws {Error} When GitHub refuses or does not answer
   *
   * @returns {Promise<void>}
   */
  async findRepository(repository: IGitHubRepository): Promise<void> {
    await this.request(this.pathOf(repository), { method: 'GET' });
  }

  /**
   * Open a pull request; when GitHub refuses because one is already open for the branch, that one
   *
   * @param {IGitHubRepository} repository
   * @param {INewPullRequest} pullRequest
   *
   * @throws {Error} When GitHub refuses and no open pull request of the branch exists, or does not answer
   *
   * @returns {Promise<IPullRequest>}
   */
  async createPullRequest(repository: IGitHubRepository, pullRequest: INewPullRequest): Promise<IPullRequest> {
    const { ok, status, body } = await this.send(`${this.pathOf(repository)}/pulls`, {
      method: 'POST',
      body: JSON.stringify(pullRequest)
    });

    if (status === UNPROCESSABLE) {
      const open = await this.findOpenPullRequest(repository, pullRequest.head);

      if (open) {
        return open;
      }
    }

    if (!ok) {
      throw new Error(`GitHub answered ${status} to POST ${this.pathOf(repository)}/pulls`);
    }

    return this.pullRequestOf(body);
  }

  /**
   * The open pull request of a branch of the repository itself
   *
   * @param {IGitHubRepository} repository
   * @param {string} head Branch
   *
   * @throws {Error} When GitHub refuses or does not answer
   *
   * @returns {Promise<IPullRequest | undefined>}
   */
  async findOpenPullRequest(repository: IGitHubRepository, head: string): Promise<IPullRequest | undefined> {
    const query = new URLSearchParams({ state: 'open', head: `${repository.owner}:${head}` });
    const found = pullRequestsSchema.parse(await this.request(`${this.pathOf(repository)}/pulls?${query.toString()}`, { method: 'GET' }));

    return found[0] ? this.pullRequestOf(found[0]) : undefined;
  }

  /**
   * A pull request by its number
   *
   * @param {IGitHubRepository} repository
   * @param {number} pullNumber
   *
   * @throws {Error} When GitHub refuses or does not answer
   *
   * @returns {Promise<IPullRequest>}
   */
  async findPullRequest(repository: IGitHubRepository, pullNumber: number): Promise<IPullRequest> {
    return this.pullRequestOf(await this.request(`${this.pathOf(repository)}/pulls/${pullNumber}`, { method: 'GET' }));
  }

  /**
   * A pull request of GitHub as the watcher needs it
   *
   * @param {unknown} body
   *
   * @throws {Error} When the answer has another shape
   *
   * @returns {IPullRequest}
   */
  private pullRequestOf(body: unknown): IPullRequest {
    const pullRequest = pullRequestSchema.parse(body);

    return {
      number: pullRequest.number,
      url: pullRequest.html_url,
      isOpen: pullRequest.state === 'open',
      mergedAt: pullRequest.merged_at ?? undefined
    };
  }

  /**
   * Path of a repository in the API
   *
   * @param {IGitHubRepository} repository
   *
   * @returns {string}
   */
  private pathOf(repository: IGitHubRepository): string {
    return `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}`;
  }

  /**
   * One request that must succeed
   *
   * @param {string} path
   * @param {RequestInit} init
   *
   * @throws {Error} When GitHub refuses or does not answer
   *
   * @returns {Promise<unknown>}
   */
  private async request(path: string, init: RequestInit): Promise<unknown> {
    const { ok, status, body } = await this.send(path, init);

    if (!ok) {
      throw new Error(`GitHub answered ${status} to ${init.method ?? 'GET'} ${path.split('?')[0]}`);
    }

    return body;
  }

  /**
   * One request, whatever it answers
   *
   * @param {string} path
   * @param {RequestInit} init
   *
   * @throws {Error} When the token is not set or GitHub does not answer in time
   *
   * @returns {Promise<{ ok: boolean, status: number, body: unknown }>} The body only of a successful answer
   */
  private async send(path: string, init: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
    const token = this.configService.get('GITHUB_TOKEN', { infer: true });

    if (!token) {
      throw new Error('GITHUB_TOKEN is not set');
    }

    const response = await fetch(`${GITHUB_API_URL}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': GITHUB_API_VERSION
      },
      signal: AbortSignal.timeout(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }))
    });
    const text = await response.text();

    return { ok: response.ok, status: response.status, body: text && response.ok ? (JSON.parse(text) as unknown) : undefined };
  }
}
