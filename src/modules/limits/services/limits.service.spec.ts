import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { LimitsService } from './limits.service.js';

/**
 * An hour in milliseconds
 *
 * @type {number}
 */
const HOUR_MS = 3_600_000;

describe('LimitsService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: LimitsService;
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await temporaryFolder('limits');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ AGENT_RUNS_PER_HOUR: 2, CHERGOVYI_STATE_DIR: stateDir }));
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
    it('should allow runs up to the limit and refuse the next one', async () => {
      expect(await subjectUnderTest.acquireRun(0)).toBe(true);
      expect(await subjectUnderTest.acquireRun(1000)).toBe(true);
      expect(await subjectUnderTest.acquireRun(2000)).toBe(false);
    });

    it('should count only the runs of the last hour', async () => {
      await subjectUnderTest.acquireRun(0);
      await subjectUnderTest.acquireRun(1000);

      expect(await subjectUnderTest.acquireRun(HOUR_MS - 1)).toBe(false);
      expect(await subjectUnderTest.acquireRun(HOUR_MS)).toBe(true);
    });
  });
});
