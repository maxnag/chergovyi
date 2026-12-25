import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FIX_SETTINGS } from '../../../../test/fixtures/fix-context.fixture.js';
import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { FixPipeline } from '../../fix/services/fix.pipeline.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { AgentReadinessService } from './agent-readiness.service.js';
import { FixScheduler } from './fix.scheduler.js';

/**
 * A target with fixes and one without
 */
const TARGETS = [
  targetFixture('/srv/shop', {
    youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } },
    fix: FIX_SETTINGS
  }),
  targetFixture('/srv/blog', { name: 'blog' })
];

/**
 * A sorted defect with a ticket
 *
 * @param {Partial<IIncident>} changes
 *
 * @returns {IIncident}
 */
function defect(changes: Partial<IIncident> = {}): IIncident {
  return incidentFixture({ verdict: 'code_bug' as never, ticketId: 'SHOP-12', triagedAt: '2026-01-01T10:01:00.000Z', ...changes });
}

describe('FixScheduler (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: FixScheduler;
  let fixPipeline: DeepMocked<FixPipeline>;
  let incidentsStore: DeepMocked<IncidentsStore>;
  let limitsService: DeepMocked<LimitsService>;
  let agentReadinessService: DeepMocked<AgentReadinessService>;

  /**
   * Start the next fix and wait for it, as a shutdown would
   *
   * @returns {Promise<void>}
   */
  async function startAndWait(): Promise<void> {
    subjectUnderTest.startNext();
    await subjectUnderTest.onApplicationShutdown();
  }

  beforeEach(async () => {
    fixPipeline = createMock<FixPipeline>();
    fixPipeline.needsOwnerAtOnce.mockImplementation(incident => Boolean(incident.suspiciousInput));
    incidentsStore = createMock<IncidentsStore>();
    incidentsStore.findAll.mockResolvedValue([defect()]);
    limitsService = createMock<LimitsService>();
    limitsService.isPaused.mockResolvedValue(false);
    limitsService.acquireRun.mockResolvedValue(true);
    agentReadinessService = createMock<AgentReadinessService>();
    agentReadinessService.isReady.mockResolvedValue(true);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ FIX_MAX_OPEN: 3, FIX_MAX_RUNS_PER_INCIDENT: 2 }));
    moduleFixture = await Test.createTestingModule({
      providers: [
        FixScheduler,
        { provide: FixPipeline, useValue: fixPipeline },
        { provide: IncidentsStore, useValue: incidentsStore },
        { provide: LimitsService, useValue: limitsService },
        { provide: TargetsService, useValue: createMock<TargetsService>({ findAll: async () => Promise.resolve(TARGETS) }) },
        { provide: AgentReadinessService, useValue: agentReadinessService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(FixScheduler);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should fix a sorted defect with a ticket of a target with fixes, taking a run of the day', async () => {
    await startAndWait();

    expect(limitsService.acquireRun).toHaveBeenCalledWith('fix', expect.any(Number));
    expect(fixPipeline.processIncident).toHaveBeenCalledWith(
      TARGETS[0],
      expect.objectContaining({ ticketId: 'SHOP-12' }),
      expect.any(AbortSignal)
    );
  });

  it('should leave alone what is not a candidate', async () => {
    incidentsStore.findAll.mockResolvedValue([
      defect({ verdict: 'unknown' as never }),
      defect({ ticketId: undefined }),
      defect({ fix: { status: 'committed' as never, attempts: 1, startedAt: '2026-01-01T11:00:00.000Z' } }),
      defect({ targetName: 'blog' })
    ]);

    await startAndWait();

    expect(fixPipeline.processIncident).not.toHaveBeenCalled();
    expect(limitsService.acquireRun).not.toHaveBeenCalled();
  });

  describe('a repeat of the fix', () => {
    /**
     * A fix that ran once and ended
     *
     * @param {string} status
     * @param {Partial<NonNullable<IIncident['fix']>>} changes
     *
     * @returns {NonNullable<IIncident['fix']>}
     */
    function ended(status: string, changes: Partial<NonNullable<IIncident['fix']>> = {}): NonNullable<IIncident['fix']> {
      return {
        status: status as never,
        attempts: 1,
        runs: 1,
        startedAt: '2026-01-01T11:00:00.000Z',
        endedAt: '2026-01-01T12:00:00.000Z',
        ...changes
      };
    }

    /**
     * Whether a fix starts for the only incident in the journal
     *
     * @param {Partial<IIncident>} changes
     *
     * @returns {Promise<boolean>}
     */
    async function startsFor(changes: Partial<IIncident>): Promise<boolean> {
      incidentsStore.findAll.mockResolvedValue([defect(changes)]);
      await startAndWait();

      return fixPipeline.processIncident.mock.calls.length > 0;
    }

    it('should run again at once after an interruption', async () => {
      expect(await startsFor({ fix: ended('interrupted') })).toBe(true);
    });

    it('should run again a fix left planned by a watcher that died, not one planned by this watcher', async () => {
      expect(await startsFor({ fix: ended('planned', { endedAt: undefined }) })).toBe(true);
    });

    it('should not take a fix planned after this watcher started as abandoned', async () => {
      const startedAt = new Date(Date.now() + 60_000).toISOString();

      expect(await startsFor({ fix: ended('planned', { startedAt, endedAt: undefined }) })).toBe(false);
    });

    it.each(['already_fixed', 'failed'])('should run again after %s once the error is seen after the end', async status => {
      expect(await startsFor({ lastSeenAt: '2026-01-01T12:00:01.000Z', fix: ended(status) })).toBe(true);
    });

    it.each(['already_fixed', 'failed'])('should not run again after %s while the error is not seen after the end', async status => {
      expect(await startsFor({ lastSeenAt: '2026-01-01T12:00:00.000Z', fix: ended(status) })).toBe(false);
    });

    it('should run again a deployed fix whose error came back, within FIX_MAX_RUNS_PER_INCIDENT', async () => {
      expect(await startsFor({ fix: ended('returned', { endedAt: undefined }) })).toBe(true);
    });

    it('should not run again a fix whose error came back after its last run', async () => {
      expect(await startsFor({ fix: ended('returned', { runs: 2 }) })).toBe(false);
    });

    it.each(['merged', 'deployed', 'verified', 'rolled_back'])('should not run again by itself after %s', async status => {
      expect(await startsFor({ lastSeenAt: '2026-01-02T00:00:00.000Z', fix: ended(status) })).toBe(false);
    });

    it.each(['needs_owner', 'committed'])('should never run again after %s', async status => {
      expect(await startsFor({ lastSeenAt: '2026-01-02T00:00:00.000Z', fix: ended(status) })).toBe(false);
    });

    it('should stop at FIX_MAX_RUNS_PER_INCIDENT runs', async () => {
      expect(await startsFor({ fix: ended('interrupted', { runs: 2 }) })).toBe(false);
    });

    it('should count a record without runs as one run', async () => {
      expect(await startsFor({ fix: ended('interrupted', { runs: undefined }) })).toBe(true);
    });
  });

  it('should take the earliest sorted defect first, one at a time', async () => {
    incidentsStore.findAll.mockResolvedValue([
      defect({ fingerprint: 'late', triagedAt: '2026-01-02T00:00:00.000Z' }),
      defect({ fingerprint: 'early', triagedAt: '2026-01-01T00:00:00.000Z' })
    ]);

    await startAndWait();

    expect(fixPipeline.processIncident).toHaveBeenCalledTimes(1);
    expect(fixPipeline.processIncident.mock.calls[0]?.[1].fingerprint).toBe('early');
  });

  it('should hand a suspicious defect to the owner without a run, then fix the next', async () => {
    incidentsStore.findAll.mockResolvedValue([
      defect({ fingerprint: 'suspicious', suspiciousInput: true, triagedAt: '2026-01-01T00:00:00.000Z' }),
      defect({ fingerprint: 'plain' })
    ]);

    await startAndWait();

    expect(fixPipeline.leaveForOwner).toHaveBeenCalledWith(
      TARGETS[0],
      expect.objectContaining({ fingerprint: 'suspicious' }),
      expect.any(String)
    );
    expect(limitsService.acquireRun).toHaveBeenCalledTimes(1);
    expect(fixPipeline.processIncident.mock.calls[0]?.[1].fingerprint).toBe('plain');
  });

  it('should start nothing while paused', async () => {
    limitsService.isPaused.mockResolvedValue(true);

    await startAndWait();

    expect(fixPipeline.processIncident).not.toHaveBeenCalled();
  });

  it.each(['plan', 'fix'])('should start nothing and take no run of the day while the agent cannot run the task %s', async broken => {
    agentReadinessService.isReady.mockImplementation(async task => Promise.resolve((task as string) !== broken));

    await startAndWait();

    expect(agentReadinessService.isReady).toHaveBeenCalledWith(broken, 'shop');
    expect(limitsService.acquireRun).not.toHaveBeenCalled();
    expect(fixPipeline.processIncident).not.toHaveBeenCalled();
  });

  it('should not ask about the agent when there is nothing to fix', async () => {
    incidentsStore.findAll.mockResolvedValue([]);

    await startAndWait();

    expect(agentReadinessService.isReady).not.toHaveBeenCalled();
  });

  it('should start nothing past FIX_RUNS_PER_DAY', async () => {
    limitsService.acquireRun.mockResolvedValue(false);

    await startAndWait();

    expect(fixPipeline.processIncident).not.toHaveBeenCalled();
  });

  /**
   * A fix of the target `shop` in the journal, apart from the candidate
   *
   * @param {string} fingerprint
   * @param {string} status
   * @param {string} targetName
   *
   * @returns {IIncident}
   */
  function fixOf(fingerprint: string, status: string, targetName = 'shop'): IIncident {
    return defect({ fingerprint, targetName, fix: { status: status as never, attempts: 1, startedAt: '2026-01-01T09:00:00.000Z' } });
  }

  it('should skip a target with FIX_MAX_OPEN open fixes in the journal, committed or in a pull request', async () => {
    incidentsStore.findAll.mockResolvedValue([defect(), fixOf('f1', 'committed'), fixOf('f2', 'pull_request'), fixOf('f3', 'committed')]);

    await startAndWait();

    expect(fixPipeline.processIncident).not.toHaveBeenCalled();
    expect(limitsService.acquireRun).not.toHaveBeenCalled();
  });

  it('should not count merged, closed or unfinished fixes, nor the fixes of another target, as open', async () => {
    incidentsStore.findAll.mockResolvedValue([
      defect(),
      fixOf('f1', 'committed'),
      fixOf('f2', 'pull_request'),
      fixOf('f3', 'merged'),
      fixOf('f4', 'closed'),
      fixOf('f5', 'needs_owner'),
      fixOf('f6', 'committed', 'blog')
    ]);

    await startAndWait();

    expect(fixPipeline.processIncident).toHaveBeenCalledTimes(1);
  });

  it('should not start a second fix while one runs, and abort it on shutdown', async () => {
    let release: () => void = () => undefined;

    fixPipeline.processIncident.mockImplementation(async (_target, _incident, signal) => {
      await new Promise<void>(resolve => {
        release = resolve;
        signal.addEventListener('abort', () => resolve());
      });
    });

    subjectUnderTest.startNext();
    await new Promise(resolve => setImmediate(resolve));
    subjectUnderTest.startNext();
    await subjectUnderTest.onApplicationShutdown();

    expect(fixPipeline.processIncident).toHaveBeenCalledTimes(1);
    expect(fixPipeline.processIncident.mock.calls[0]?.[2].aborted).toBe(true);
    release();

    subjectUnderTest.startNext();
    expect(fixPipeline.processIncident).toHaveBeenCalledTimes(1);
  });
});
