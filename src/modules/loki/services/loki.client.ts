import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { toLogEntries } from '../helpers/log-entry.helper.js';
import type { ILogEntry } from '../interfaces/log-entry.interface.js';
import { lokiStreamsSchema } from '../schemas/loki-streams.schema.js';

/**
 * Lines one query returns at most; the next poll goes on from the last of them
 *
 * @type {number}
 */
const QUERY_LIMIT = 1000;

/**
 * Reads lines from the HTTP API of a Loki
 */
@Injectable()
export class LokiClient {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Whether the Loki answers `ready`
   *
   * @param {string} baseURL
   *
   * @returns {Promise<boolean>}
   */
  async isReady(baseURL: string): Promise<boolean> {
    try {
      const response = await fetch(`${baseURL}/ready`, { signal: this.timeout() });

      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Lines of a query between two moments, oldest first
   *
   * @param {string} baseURL
   * @param {string} query
   * @param {bigint} startNs
   * @param {bigint} endNs
   *
   * @throws {Error} When Loki is unreachable or answers with an error
   *
   * @returns {Promise<ILogEntry[]>}
   */
  async findAll(baseURL: string, query: string, startNs: bigint, endNs: bigint): Promise<ILogEntry[]> {
    const parameters = new URLSearchParams({
      query,
      start: startNs.toString(),
      end: endNs.toString(),
      limit: String(QUERY_LIMIT),
      direction: 'forward'
    });
    const response = await fetch(`${baseURL}/loki/api/v1/query_range?${parameters.toString()}`, { signal: this.timeout() });

    if (!response.ok) {
      throw new Error(`Loki answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }

    return toLogEntries(lokiStreamsSchema.parse(await response.json()));
  }

  /**
   * Signal that ends a request after `HTTP_TIMEOUT_MS`
   *
   * @returns {AbortSignal}
   */
  private timeout(): AbortSignal {
    return AbortSignal.timeout(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }));
  }
}
