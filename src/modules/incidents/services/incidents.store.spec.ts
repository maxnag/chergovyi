import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import type { IObservation } from '../interfaces/observation.interface.js';
import { IncidentsStore } from './incidents.store.js';

/**
 * An error line of a fictional target
 *
 * @param {Partial<IObservation>} changes
 *
 * @returns {IObservation}
 */
function observation(changes: Partial<IObservation> = {}): IObservation {
  return {
    targetName: 'shop',
    kind: IncidentKindEnum.LOG,
    service: 'api',
    context: 'OrderService',
    message: 'Order 1 failed for olena@example.com',
    requestId: 'r-1',
    seenAt: new Date('2026-01-01T10:00:00.000Z'),
    ...changes
  };
}

describe('IncidentsStore (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: IncidentsStore;
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await temporaryFolder('incidents');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ CHERGOVYI_STATE_DIR: stateDir }));
    moduleFixture = await Test.createTestingModule({
      providers: [IncidentsStore, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(IncidentsStore);
  });

  afterEach(async () => {
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('create', () => {
    it('should record a new incident with a masked sample', async () => {
      const { incident, isNew, reopened } = await subjectUnderTest.create(observation());

      expect(isNew).toBe(true);
      expect(reopened).toBe(false);
      expect(incident).toMatchObject({ count: 1, sample: 'Order 1 failed for [email]', requestIds: ['r-1'], triageAttempts: 0 });
    });

    it('should count a repeat, keep the first sample and the newest time', async () => {
      await subjectUnderTest.create(observation());

      const { incident, isNew } = await subjectUnderTest.create(
        observation({ message: 'Order 2 failed for taras@example.com', requestId: 'r-2', seenAt: new Date('2026-01-01T11:00:00.000Z') })
      );

      expect(isNew).toBe(false);
      expect(incident).toMatchObject({ count: 2, sample: 'Order 1 failed for [email]', lastSeenAt: '2026-01-01T11:00:00.000Z' });
      expect(incident.requestIds).toEqual(['r-1', 'r-2']);
    });

    it('should keep the last five request ids', async () => {
      let last;

      for (let index = 1; index <= 7; index += 1) {
        last = await subjectUnderTest.create(observation({ requestId: `r-${index}` }));
      }

      expect(last?.incident.requestIds).toEqual(['r-3', 'r-4', 'r-5', 'r-6', 'r-7']);
    });

    it('should reopen a resolved incident', async () => {
      const { incident } = await subjectUnderTest.create(observation());

      await subjectUnderTest.update(incident.fingerprint, { resolvedAt: '2026-01-01T10:30:00.000Z' });

      const again = await subjectUnderTest.create(observation());

      expect(again.reopened).toBe(true);
      expect(again.incident.resolvedAt).toBeUndefined();
    });

    it('should keep the newest text of a problem of the whole target', async () => {
      const down = (message: string): IObservation =>
        observation({ kind: IncidentKindEnum.TARGET_DOWN, service: 'target_down', context: undefined, message });

      await subjectUnderTest.create(down('connect ECONNREFUSED'));

      const { incident } = await subjectUnderTest.create(down('HTTP 503'));

      expect(incident.sample).toBe('HTTP 503');
    });

    it('should save the journal in the state folder', async () => {
      await subjectUnderTest.create(observation());

      const saved = JSON.parse(await readFile(join(stateDir, 'incidents.json'), 'utf8')) as { incidents: unknown[] };

      expect(saved.incidents).toHaveLength(1);
    });
  });

  describe('the return of the error of a fix', () => {
    /**
     * An incident whose fix was deployed in 1.4.0 and passed its start phase at noon
     *
     * @returns {Promise<string>} Its fingerprint
     */
    async function verifiedIncident(): Promise<string> {
      const { incident } = await subjectUnderTest.create(observation({ version: '1.3.0' }));

      await subjectUnderTest.updateFix(incident.fingerprint, {
        status: 'verified' as never,
        deployedVersion: '1.4.0',
        verifiedAt: '2026-01-02T12:00:00.000Z'
      });

      return incident.fingerprint;
    }

    it('should keep the version of the newest occurrence, and not of a late older line', async () => {
      const { incident } = await subjectUnderTest.create(observation({ version: '1.3.0' }));

      await subjectUnderTest.create(observation({ version: '1.4.0', seenAt: new Date('2026-01-01T11:00:00.000Z') }));
      await subjectUnderTest.create(observation({ version: '1.2.0', seenAt: new Date('2026-01-01T10:30:00.000Z') }));
      await subjectUnderTest.create(observation({ seenAt: new Date('2026-01-01T12:00:00.000Z') }));

      expect(incident.lastVersion).toBe('1.3.0');
      expect((await subjectUnderTest.findOne(incident.fingerprint))?.lastVersion).toBe('1.4.0');
    });

    it('should mark a verified fix returned by a line of the deployed version or newer', async () => {
      const key = await verifiedIncident();

      const recorded = await subjectUnderTest.create(observation({ version: '1.4.0', seenAt: new Date('2026-01-02T13:00:00.000Z') }));

      expect(recorded.returned).toBe(true);
      expect(recorded.incident.fix).toMatchObject({
        status: 'returned',
        returnedAt: '2026-01-02T13:00:00.000Z',
        returnedVersion: '1.4.0',
        deployedVersion: '1.4.0'
      });
      expect((await subjectUnderTest.findOne(key))?.fix?.status).toBe('returned');
    });

    it('should not mark it returned by a line of an older version, nor twice', async () => {
      await verifiedIncident();

      expect(
        (await subjectUnderTest.create(observation({ version: '1.3.9', seenAt: new Date('2026-01-03T10:00:00.000Z') }))).returned
      ).toBe(false);
      expect(
        (await subjectUnderTest.create(observation({ version: '1.4.0', seenAt: new Date('2026-01-03T10:00:00.000Z') }))).returned
      ).toBe(true);
      expect(
        (await subjectUnderTest.create(observation({ version: '1.5.0', seenAt: new Date('2026-01-03T11:00:00.000Z') }))).returned
      ).toBe(false);
    });

    it('should never mark a new incident returned', async () => {
      expect((await subjectUnderTest.create(observation({ version: '9.9.9' }))).returned).toBe(false);
    });
  });

  describe('first load', () => {
    it('should read an entry sorted before the runner and the model were kept', async () => {
      const entry = {
        fingerprint: 'f-1',
        targetName: 'shop',
        kind: 'log',
        service: 'api',
        sample: 'Order 1 failed',
        requestIds: [],
        count: 1,
        firstSeenAt: '2026-01-01T10:00:00.000Z',
        lastSeenAt: '2026-01-01T10:00:00.000Z',
        triageAttempts: 1,
        verdict: 'external',
        triagedAt: '2026-01-01T10:01:00.000Z'
      };

      await writeFile(join(stateDir, 'incidents.json'), JSON.stringify({ incidents: [entry] }));

      expect(await subjectUnderTest.findAll()).toEqual([entry]);
    });

    it('should keep an incident recorded while another call loads the journal', async () => {
      const [{ incident }] = await Promise.all([subjectUnderTest.create(observation()), subjectUnderTest.findAll()]);

      expect((await subjectUnderTest.findAll()).map(known => known.fingerprint)).toEqual([incident.fingerprint]);
    });
  });

  describe('update', () => {
    it('should change the fields and keep the fingerprint', async () => {
      const { incident } = await subjectUnderTest.create(observation());
      const updated = await subjectUnderTest.update(incident.fingerprint, { verdict: undefined, ticketId: 'SHOP-1', fingerprint: 'other' });

      expect(updated).toMatchObject({ ticketId: 'SHOP-1', fingerprint: incident.fingerprint });
      expect(await subjectUnderTest.findAll()).toHaveLength(1);
    });

    it('should refuse an unknown incident', async () => {
      await expect(subjectUnderTest.update('nope', {})).rejects.toThrow('No incident nope');
    });
  });

  describe('findOne', () => {
    it('should give the incident of a fingerprint, or nothing', async () => {
      const { incident } = await subjectUnderTest.create(observation());

      expect((await subjectUnderTest.findOne(incident.fingerprint))?.count).toBe(1);
      expect(await subjectUnderTest.findOne('nope')).toBeUndefined();
    });
  });

  describe('updateFix', () => {
    it('should merge the changes into the fix and keep its other fields', async () => {
      const { incident } = await subjectUnderTest.create(observation());

      await subjectUnderTest.update(incident.fingerprint, {
        fix: { status: 'committed' as never, attempts: 1, branch: 'fix/shop-1-a', startedAt: '2026-01-01T10:00:00.000Z' }
      });

      const updated = await subjectUnderTest.updateFix(incident.fingerprint, {
        status: 'pull_request' as never,
        pullRequest: { number: 7, url: 'https://github.com/acme/shop/pull/7' }
      });

      expect(updated.fix).toEqual({
        status: 'pull_request',
        attempts: 1,
        branch: 'fix/shop-1-a',
        startedAt: '2026-01-01T10:00:00.000Z',
        pullRequest: { number: 7, url: 'https://github.com/acme/shop/pull/7' }
      });
    });

    it('should start a planned fix for an incident without one', async () => {
      const { incident } = await subjectUnderTest.create(observation());

      expect((await subjectUnderTest.updateFix(incident.fingerprint, { attempts: 1 })).fix).toMatchObject({
        status: 'planned',
        attempts: 1
      });
    });

    it('should refuse an unknown incident', async () => {
      await expect(subjectUnderTest.updateFix('nope', {})).rejects.toThrow('No incident nope');
    });

    it('should save the fields of a pull request in the journal file', async () => {
      const { incident } = await subjectUnderTest.create(observation());

      await subjectUnderTest.updateFix(incident.fingerprint, {
        status: 'merged' as never,
        pullRequest: { number: 7, url: 'https://github.com/acme/shop/pull/7' },
        publishAttempts: 1,
        mergedAt: '2026-01-02T10:00:00.000Z'
      });

      const saved = JSON.parse(await readFile(join(stateDir, 'incidents.json'), 'utf8')) as { incidents: { fix: unknown }[] };

      expect(saved.incidents[0]?.fix).toMatchObject({ status: 'merged', publishAttempts: 1, mergedAt: '2026-01-02T10:00:00.000Z' });
    });
  });
});
