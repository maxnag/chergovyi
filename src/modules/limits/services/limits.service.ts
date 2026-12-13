import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { readJSONFile, writeJSONFile } from '../../../common/helpers/json-file.helper.js';
import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { RunKindEnum } from '../enums/run-kind.enum.js';

/**
 * Sliding window, file and setting of the limit of each kind of run: sorting per hour, fixes per day
 *
 * @type {Readonly<Record<RunKindEnum, { windowMs: number, file: string, setting: 'AGENT_RUNS_PER_HOUR' | 'FIX_RUNS_PER_DAY' }>>}
 */
const RUN_LIMITS: Readonly<
  Record<RunKindEnum, { readonly windowMs: number; readonly file: string; readonly setting: 'AGENT_RUNS_PER_HOUR' | 'FIX_RUNS_PER_DAY' }>
> = {
  /** 1 hour */
  [RunKindEnum.TRIAGE]: { windowMs: 3_600_000, file: 'agent-runs.json', setting: 'AGENT_RUNS_PER_HOUR' },
  /** 1 day */
  [RunKindEnum.FIX]: { windowMs: 86_400_000, file: 'fix-runs.json', setting: 'FIX_RUNS_PER_DAY' }
};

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
 * Brakes on the agent: the pause file and the number of runs of each kind in its sliding window, kept across restarts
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
   * Take one run of a kind if its window still has one
   *
   * @param {RunKindEnum} kind
   * @param {number} nowMs
   *
   * @returns {Promise<boolean>} Whether the run may start
   */
  async acquireRun(kind: RunKindEnum, nowMs: number): Promise<boolean> {
    const limit = RUN_LIMITS[kind];
    const path = join(this.stateDir(), limit.file);
    const runs = await readJSONFile(path, runsSchema, { startedAtMs: [] });
    const recent = runs.startedAtMs.filter(startedAtMs => nowMs - startedAtMs < limit.windowMs);

    if (recent.length >= this.configService.get(limit.setting, { infer: true })) {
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
