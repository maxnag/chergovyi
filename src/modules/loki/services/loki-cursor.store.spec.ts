import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import type { ILogEntry } from '../interfaces/log-entry.interface.js';
import { LokiCursorStore } from './loki-cursor.store.js';

/**
 * Nanoseconds in a second
 *
 * @type {bigint}
 */
const SECOND_NS = 1_000_000_000n;

/**
 * A line of Loki at a moment, in seconds
 *
 * @param {bigint} seconds
 * @param {string} message
 *
 * @returns {ILogEntry}
 */
function entry(seconds: bigint, message: string): ILogEntry {
  const timestampNs = seconds * SECOND_NS;

  return {
    timestampNs,
    timestampMs: +String(seconds * 1000n),
    key: `${timestampNs}:${message}`,
    service: 'api',
    severity: 'error',
    message
  };
}

describe('LokiCursorStore (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: LokiCursorStore;
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await temporaryFolder('cursor');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ LOKI_OVERLAP_MS: 10_000, CHERGOVYI_STATE_DIR: stateDir }));
    moduleFixture = await Test.createTestingModule({
      providers: [LokiCursorStore, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(LokiCursorStore);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should start the first read now', async () => {
    expect(await subjectUnderTest.findStart('shop', 100n * SECOND_NS)).toBe(100n * SECOND_NS);
  });

  it('should start the next read at the newest line minus the overlap', async () => {
    await subjectUnderTest.update('shop', [entry(100n, 'a'), entry(105n, 'b')], 110n * SECOND_NS);

    expect(await subjectUnderTest.findStart('shop', 200n * SECOND_NS)).toBe(95n * SECOND_NS);
  });

  it('should move the cursor to the end of the read when no line came', async () => {
    await subjectUnderTest.update('shop', [], 110n * SECOND_NS);

    expect(await subjectUnderTest.findStart('shop', 200n * SECOND_NS)).toBe(100n * SECOND_NS);
  });

  it('should give a line read again inside the overlap only once', async () => {
    const first = await subjectUnderTest.update('shop', [entry(100n, 'a')], 101n * SECOND_NS);
    const second = await subjectUnderTest.update('shop', [entry(100n, 'a'), entry(102n, 'late')], 103n * SECOND_NS);

    expect(first.map(line => line.message)).toEqual(['a']);
    expect(second.map(line => line.message)).toEqual(['late']);
  });

  it('should forget the keys older than the overlap', async () => {
    await subjectUnderTest.update('shop', [entry(100n, 'old'), entry(120n, 'new')], 121n * SECOND_NS);

    const saved = JSON.parse(await readFile(join(stateDir, 'loki-cursors.json'), 'utf8')) as Record<string, { recentKeys: string[] }>;

    expect(saved.shop?.recentKeys).toEqual([`${120n * SECOND_NS}:new`]);
  });

  it('should keep the cursors of targets read at the same time', async () => {
    await Promise.all([
      subjectUnderTest.update('shop', [entry(100n, 'a')], 101n * SECOND_NS),
      subjectUnderTest.update('blog', [entry(50n, 'b')], 51n * SECOND_NS)
    ]);

    expect(await subjectUnderTest.findStart('shop', 0n)).toBe(90n * SECOND_NS);
    expect(await subjectUnderTest.findStart('blog', 0n)).toBe(40n * SECOND_NS);
  });

  it('should keep a cursor for each target in the state folder', async () => {
    await subjectUnderTest.update('shop', [entry(100n, 'a')], 101n * SECOND_NS);
    await subjectUnderTest.update('blog', [entry(50n, 'b')], 51n * SECOND_NS);

    const saved = JSON.parse(await readFile(join(stateDir, 'loki-cursors.json'), 'utf8')) as Record<string, { cursorNs: string }>;

    expect(saved.shop?.cursorNs).toBe(String(100n * SECOND_NS));
    expect(saved.blog?.cursorNs).toBe(String(50n * SECOND_NS));
  });
});
