import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import type { IEnv } from '../../../config/env.schema.js';
import { withoutFences } from '../../incidents/helpers/fence.helper.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IPlanAnswer } from '../schemas/plan-answer.schema.js';

/**
 * Base address of the REST API of Context7
 *
 * @type {string}
 */
const CONTEXT7_URL = 'https://context7.com/api/v2';

/**
 * A topic a model may ask for: a few lowercase words
 *
 * @type {RegExp}
 */
const TOPIC_PATTERN = /^[a-z0-9 .-]{1,60}$/;

/**
 * Characters of the documentation of one library kept for the prompt
 *
 * @type {number}
 */
const MAX_DOCS_LENGTH = 6000;

/**
 * Dependencies of a `package.json`
 */
const packageSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional()
});

/**
 * Libraries found by a search, as Context7 sends them
 */
const searchSchema = z.looseObject({ results: z.array(z.looseObject({ id: z.string() })) });

/**
 * Documentation of libraries for a fix. The watcher asks Context7, never the agent: the plan only names a library
 * and a topic; the library must be a dependency of the target, the topic a few plain words, and the answer comes back
 * clipped and fenced as data. Context7 out of reach is no error: the fix goes on without it
 */
@Injectable()
export class LibraryDocsClient {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(LibraryDocsClient.name);

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Documentation the plan asked for, each library under its name; empty when nothing passed or was found
   *
   * @param {IPlanAnswer['docs_needed']} needed
   * @param {string} worktree
   *
   * @returns {Promise<string>}
   */
  async findAll(needed: IPlanAnswer['docs_needed'], worktree: string): Promise<string> {
    const dependencies = await this.dependenciesOf(worktree);
    const allowed = needed.filter(({ library, topic }) => dependencies.has(library) && TOPIC_PATTERN.test(topic));

    if (allowed.length < needed.length) {
      this.logger.log({ message: 'Documentation requests dropped', asked: needed.length, kept: allowed.length });
    }

    const results = await Promise.allSettled(allowed.map(async ({ library, topic }) => this.findOne(library, topic)));
    const sections: string[] = [];

    results.forEach((result, index) => {
      const library = allowed[index]?.library ?? '';

      if (result.status === 'fulfilled' && result.value) {
        sections.push(`# Library ${library}\n\n${result.value}`);
      } else if (result.status === 'rejected') {
        this.logger.warn({ message: 'Context7 failed', library, error_message: (result.reason as Error).message });
      }
    });

    return sections.join('\n\n');
  }

  /**
   * Documentation of one library on one topic
   *
   * @param {string} library
   * @param {string} topic
   *
   * @throws {Error} When Context7 refuses or does not answer
   *
   * @returns {Promise<string | undefined>}
   */
  private async findOne(library: string, topic: string): Promise<string | undefined> {
    const search = searchSchema.parse(JSON.parse(await this.request('/libs/search', { libraryName: library, query: topic })));
    const libraryId = search.results[0]?.id;

    if (!libraryId) {
      return undefined;
    }

    const text = await this.request('/context', { libraryId, query: topic, type: 'txt' });

    return withoutFences(sanitize(text.slice(0, MAX_DOCS_LENGTH)));
  }

  /**
   * Names of the dependencies of the worktree
   *
   * @param {string} worktree
   *
   * @returns {Promise<Set<string>>}
   */
  private async dependenciesOf(worktree: string): Promise<Set<string>> {
    try {
      const manifest = packageSchema.parse(JSON.parse(await readFile(join(worktree, 'package.json'), 'utf8')));

      return new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})]);
    } catch {
      return new Set();
    }
  }

  /**
   * One GET with the key, when it is set, and a timeout
   *
   * @param {string} path
   * @param {Readonly<Record<string, string>>} query
   *
   * @throws {Error}
   *
   * @returns {Promise<string>} Body of the answer
   */
  private async request(path: string, query: Readonly<Record<string, string>>): Promise<string> {
    const key = this.configService.get('CONTEXT7_API_KEY', { infer: true });
    const response = await fetch(`${CONTEXT7_URL}${path}?${new URLSearchParams(query).toString()}`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }))
    });

    if (!response.ok) {
      throw new Error(`Context7 answered ${response.status} to ${path}`);
    }

    return response.text();
  }
}
