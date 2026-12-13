import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { readJSONFile, writeJSONFile } from '../../../common/helpers/json-file.helper.js';
import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';

/**
 * 1 hour — the sliding window of the run limit
 *
 * @type {number}
 */
const HOUR_MS = 3_600_000;

/**
 * Name of the file that stops every run of the agent while it exists
 *
 * @type {string}
 */
const PAUSE_FILE = 'PAUSE';

/**
 * Stored moments of the runs, milliseconds since the epoch
 */
const runsSchema = z.object({ startedAtMs: z.array(z.number().int().nonnegative()) });

/**
 * Brakes on the agent: the pause file and the number of runs in a sliding hour, kept across restarts
 */
@Injectable()
export class LimitsService {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Whether the owner paused the agent with `state/PAUSE`
   *
   * @returns {Promise<boolean>}
   */
  async isPaused(): Promise<boolean> {
    try {
      await access(join(this.stateDir(), PAUSE_FILE));

      return true;
    } catch {
      return false;
    }
  }

  /**
   * Take one run of the agent if the hour still has one
   *
   * @param {number} nowMs
   *
   * @returns {Promise<boolean>} Whether the run may start
   */
  async acquireRun(nowMs: number): Promise<boolean> {
    const path = join(this.stateDir(), 'agent-runs.json');
    const runs = await readJSONFile(path, runsSchema, { startedAtMs: [] });
    const recent = runs.startedAtMs.filter(startedAtMs => nowMs - startedAtMs < HOUR_MS);

    if (recent.length >= this.configService.get('AGENT_RUNS_PER_HOUR', { infer: true })) {
      return false;
    }

    await writeJSONFile(path, { startedAtMs: [...recent, nowMs] });

    return true;
  }

  /**
   * Absolute state folder
   *
   * @returns {string}
   */
  private stateDir(): string {
    return resolveSettingPath(this.configService.get('CHERGOVYI_STATE_DIR', { infer: true }));
  }
}
