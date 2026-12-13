import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { readJSONFile, writeJSONFile } from '../../../common/helpers/json-file.helper.js';
import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import type { ILogEntry } from '../interfaces/log-entry.interface.js';

/**
 * Nanoseconds in a millisecond
 *
 * @type {bigint}
 */
const NS_PER_MS = 1_000_000n;

/**
 * Stored cursor of a target: the time of the newest line read, and the keys of the lines inside the overlap
 */
const cursorsSchema = z.record(
  z.string(),
  z.object({
    cursorNs: z.string().regex(/^\d+$/),
    recentKeys: z.array(z.string())
  })
);

/**
 * Cursors of all targets
 */
type ICursors = z.infer<typeof cursorsSchema>;

/**
 * Where reading Loki stopped for each target. A query reaches `LOKI_OVERLAP_MS` behind the cursor, because Loki takes
 * lines in late; the keys of the lines already read inside that overlap keep them from being read twice
 */
@Injectable()
export class LokiCursorStore {
  /**
   * Cursors, loading or loaded: one load shared by every call, so targets read at the same time share one record
   *
   * @var {Promise<ICursors> | undefined}
   */
  private cursors: Promise<ICursors> | undefined;

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Start of the next query of a target; a target read for the first time starts now, its history is not sorted
   *
   * @param {string} targetName
   * @param {bigint} nowNs
   *
   * @returns {Promise<bigint>}
   */
  async findStart(targetName: string, nowNs: bigint): Promise<bigint> {
    const cursor = (await this.load())[targetName];
    const overlapNs = BigInt(this.configService.get('LOKI_OVERLAP_MS', { infer: true })) * NS_PER_MS;

    return cursor ? BigInt(cursor.cursorNs) - overlapNs : nowNs;
  }

  /**
   * Keep only the lines not read before, and move the cursor past them
   *
   * @param {string} targetName
   * @param {readonly ILogEntry[]} entries Lines of the last query, oldest first
   * @param {bigint} endNs End of the last query
   *
   * @returns {Promise<ILogEntry[]>}
   */
  async update(targetName: string, entries: readonly ILogEntry[], endNs: bigint): Promise<ILogEntry[]> {
    const cursors = await this.load();
    const known = new Set(cursors[targetName]?.recentKeys ?? []);
    const fresh = entries.filter(entry => !known.has(entry.key));
    const newest = entries.at(-1)?.timestampNs;
    const cursorNs = newest !== undefined && newest < endNs ? newest : endNs;
    const overlapNs = BigInt(this.configService.get('LOKI_OVERLAP_MS', { infer: true })) * NS_PER_MS;
    const recentKeys = [...known, ...fresh.map(entry => entry.key)].filter(key => BigInt(key.split(':')[0] ?? '0') >= cursorNs - overlapNs);

    cursors[targetName] = { cursorNs: cursorNs.toString(), recentKeys };
    await writeJSONFile(this.path(), cursors);

    return fresh;
  }

  /**
   * Cursors from the state folder, read once
   *
   * @returns {Promise<ICursors>}
   */
  private async load(): Promise<ICursors> {
    if (!this.cursors) {
      this.cursors = readJSONFile(this.path(), cursorsSchema, {});
      this.cursors.catch(() => {
        this.cursors = undefined;
      });
    }

    return this.cursors;
  }

  /**
   * Path of the cursors file
   *
   * @returns {string}
   */
  private path(): string {
    return join(resolveSettingPath(this.configService.get('CHERGOVYI_STATE_DIR', { infer: true })), 'loki-cursors.json');
  }
}
