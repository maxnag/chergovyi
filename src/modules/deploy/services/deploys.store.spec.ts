import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import type { IDeployRecord } from '../schemas/deploy-record.schema.js';
import { DeploysStore } from './deploys.store.js';

/**
 * A deployment of a fictional target
 *
 * @param {Partial<IDeployRecord>} changes
 *
 * @returns {IDeployRecord}
 */
function recordOf(changes: Partial<IDeployRecord> = {}): IDeployRecord {
  return {
    targetName: 'shop',
    status: 'starting' as never,
    version: '1.3.0',
    tag: 'v1.3.0',
    commit: 'c130',
    previousVersion: '1.2.0',
    previousRef: 'v1.2.0',
    fingerprints: ['f1'],
    startedAt: '2026-01-02T10:00:00.000Z',
    stopped: false,
    ...changes
  };
}

describe('DeploysStore (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: DeploysStore;
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await temporaryFolder('deploys-state');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_STATE_DIR: stateDir }));
    moduleFixture = await Test.createTestingModule({
      providers: [DeploysStore, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(DeploysStore);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should find nothing before the first deployment', async () => {
    expect(await subjectUnderTest.findOne('shop')).toBeUndefined();
  });

  it('should keep one record per target, the last one written', async () => {
    await subjectUnderTest.save(recordOf());
    await subjectUnderTest.save(recordOf({ targetName: 'blog' }));
    await subjectUnderTest.save(recordOf({ status: 'live' as never }));

    const journal = JSON.parse(await readFile(join(stateDir, 'deploys.json'), 'utf8')) as { deploys: IDeployRecord[] };

    expect(journal.deploys.map(record => [record.targetName, record.status])).toEqual([
      ['blog', 'starting'],
      ['shop', 'live']
    ]);
  });

  it('should change fields of a record and keep the others', async () => {
    await subjectUnderTest.save(recordOf());

    const updated = await subjectUnderTest.update('shop', { status: 'rolled_back' as never, stopped: true, targetName: 'other' });

    expect(updated).toMatchObject({ targetName: 'shop', status: 'rolled_back', stopped: true, tag: 'v1.3.0' });
    expect(await subjectUnderTest.findOne('shop')).toEqual(updated);
  });

  it('should refuse to change a target without a record', async () => {
    await expect(subjectUnderTest.update('shop', { stopped: false })).rejects.toThrow('No deployment of shop');
  });

  it('should see a change another process wrote, such as pnpm deploy:resume', async () => {
    await subjectUnderTest.save(recordOf({ stopped: true }));
    await writeFile(join(stateDir, 'deploys.json'), JSON.stringify({ deploys: [recordOf({ stopped: false })] }));

    expect((await subjectUnderTest.findOne('shop'))?.stopped).toBe(false);
  });
});
