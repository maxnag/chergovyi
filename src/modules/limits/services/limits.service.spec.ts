import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import type { RunKindEnum } from '../enums/run-kind.enum.js';
import { LimitsService } from './limits.service.js';

/**
 * An hour in milliseconds
 *
 * @type {number}
 */
const HOUR_MS = 3_600_000;

/**
 * A day in milliseconds
 *
 * @type {number}
 */
const DAY_MS = 86_400_000;

describe('LimitsService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: LimitsService;
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await temporaryFolder('limits');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ AGENT_RUNS_PER_HOUR: 2, FIX_RUNS_PER_DAY: 1, CHERGOVYI_STATE_DIR: stateDir }));
    moduleFixture = await Test.createTestingModule({
      providers: [LimitsService, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(LimitsService);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('isPaused', () => {
    it('should be false without the pause file', async () => {
      expect(await subjectUnderTest.isPaused()).toBe(false);
    });

    it('should be true with the pause file', async () => {
      await writeFile(join(stateDir, 'PAUSE'), '');

      expect(await subjectUnderTest.isPaused()).toBe(true);
    });
  });

  describe('acquireRun', () => {
    it('should allow runs of sorting up to the limit and refuse the next one', async () => {
      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, 0)).toBe(true);
      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, 1000)).toBe(true);
      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, 2000)).toBe(false);
    });

    it('should count only the runs of sorting of the last hour', async () => {
      await subjectUnderTest.acquireRun('triage' as RunKindEnum, 0);
      await subjectUnderTest.acquireRun('triage' as RunKindEnum, 1000);

      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, HOUR_MS - 1)).toBe(false);
      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, HOUR_MS)).toBe(true);
    });

    it('should count fixes in a day of their own, apart from sorting', async () => {
      expect(await subjectUnderTest.acquireRun('fix' as RunKindEnum, 0)).toBe(true);
      expect(await subjectUnderTest.acquireRun('fix' as RunKindEnum, DAY_MS - 1)).toBe(false);
      expect(await subjectUnderTest.acquireRun('triage' as RunKindEnum, 1000)).toBe(true);
      expect(await subjectUnderTest.acquireRun('fix' as RunKindEnum, DAY_MS)).toBe(true);
    });

    it('should keep fixes in their own file', async () => {
      await subjectUnderTest.acquireRun('fix' as RunKindEnum, 5);

      expect(JSON.parse(await readFile(join(stateDir, 'fix-runs.json'), 'utf8'))).toEqual({ startedAtMs: [5] });
      await expect(readFile(join(stateDir, 'agent-runs.json'), 'utf8')).rejects.toThrow();
    });
  });
});
