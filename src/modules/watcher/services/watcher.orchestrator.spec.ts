import { access, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deployTargetFixture } from '../../../../test/fixtures/deploy-target.fixture.js';
import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { triageResultFixture } from '../../../../test/fixtures/triage-result.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { DeployTicketsService } from '../../deploy/services/deploy-tickets.service.js';
import { DeployScheduler } from '../../deploy/services/deploy.scheduler.js';
import { WorktreeService } from '../../fix/services/worktree.service.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { PartChecker } from '../../health/services/part.checker.js';
import { VerdictEnum } from '../../incidents/enums/verdict.enum.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import type { ILogEntry } from '../../loki/interfaces/log-entry.interface.js';
import { LokiCursorStore } from '../../loki/services/loki-cursor.store.js';
import { LokiClient } from '../../loki/services/loki.client.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { PreflightService } from '../../preflight/services/preflight.service.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { TriageAgent } from '../../triage/services/triage.agent.js';
import { AgentReadinessService } from './agent-readiness.service.js';
import { FixScheduler } from './fix.scheduler.js';
import { PullRequestWatcher } from './pull-request.watcher.js';
import { WatcherOrchestrator } from './watcher.orchestrator.js';

/**
 * An error line of Loki
 *
 * @param {string} message
 * @param {Partial<ILogEntry>} changes
 *
 * @returns {ILogEntry}
 */
function line(message: string, changes: Partial<ILogEntry> = {}): ILogEntry {
  return {
    timestampNs: 1_000_000_000n,
    timestampMs: 1000,
    key: `1000000000:${message}`,
    service: 'api',
    severity: 'error',
    context: 'OrderService',
    message,
    ...changes
  };
}

describe('WatcherOrchestrator (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: WatcherOrchestrator;
  let stateDir: string;
  let lokiClient: DeepMocked<LokiClient>;
  let healthChecker: DeepMocked<HealthChecker>;
  let partChecker: DeepMocked<PartChecker>;
  let agentReadinessService: DeepMocked<AgentReadinessService>;
  let triageAgent: DeepMocked<TriageAgent>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;
  let fixScheduler: DeepMocked<FixScheduler>;
  let pullRequestWatcher: DeepMocked<PullRequestWatcher>;
  let deployScheduler: DeepMocked<DeployScheduler>;
  let deployTicketsService: DeepMocked<DeployTicketsService>;
  let targets: ITarget[];
  let worktreeService: DeepMocked<WorktreeService>;
  let incidentsStore: IncidentsStore;

  /**
   * One pass of the loop: start it, then wait for the pass while stopping
   *
   * @returns {Promise<void>}
   */
  async function runPass(): Promise<void> {
    await subjectUnderTest.onApplicationBootstrap();
    await subjectUnderTest.onApplicationShutdown();
  }

  /**
   * Texts sent to Telegram
   *
   * @returns {string[]}
   */
  function messages(): string[] {
    return telegramNotifier.send.mock.calls.map(([, text]) => text);
  }

  beforeEach(async () => {
    stateDir = await temporaryFolder('watcher');

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({
        CHERGOVYI_STATE_DIR: stateDir,
        POLL_INTERVAL_MS: 3_600_000,
        GROUP_WINDOW_MS: 0,
        TRIAGE_MAX_ATTEMPTS: 2,
        AGENT_RUNS_PER_HOUR: 6,
        REPEAT_NOTICE_MS: 3_600_000,
        HEALTH_FAILURES_TO_ALERT: 2
      })
    );
    lokiClient = createMock<LokiClient>();
    lokiClient.findAll.mockResolvedValue([]);
    healthChecker = createMock<HealthChecker>();
    healthChecker.check.mockResolvedValue({ ok: true });
    partChecker = createMock<PartChecker>();
    partChecker.check.mockResolvedValue([]);
    agentReadinessService = createMock<AgentReadinessService>();
    agentReadinessService.isReady.mockResolvedValue(true);
    triageAgent = createMock<TriageAgent>();
    triageAgent.processIncident.mockResolvedValue(triageResultFixture());
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.findFirst.mockResolvedValue(undefined);
    youTrackClient.createIssue.mockResolvedValue('SHOP-1');
    youTrackClient.linkOf.mockImplementation(id => `https://tracker.example/issue/${id}`);
    telegramNotifier = createMock<TelegramNotifier>();
    telegramNotifier.send.mockResolvedValue(undefined);
    fixScheduler = createMock<FixScheduler>();
    pullRequestWatcher = createMock<PullRequestWatcher>();
    deployScheduler = createMock<DeployScheduler>();
    deployScheduler.isRestarting.mockResolvedValue(false);
    deployTicketsService = createMock<DeployTicketsService>();
    targets = [targetFixture()];
    worktreeService = createMock<WorktreeService>();
    worktreeService.isChangedLocally.mockResolvedValue(false);

    const lokiCursorStore = createMock<LokiCursorStore>();

    lokiCursorStore.findStart.mockResolvedValue(0n);
    lokiCursorStore.update.mockImplementation(async (_target, entries) => Promise.resolve([...entries]));

    moduleFixture = await Test.createTestingModule({
      providers: [
        WatcherOrchestrator,
        IncidentsStore,
        LimitsService,
        {
          provide: PreflightService,
          useValue: createMock<PreflightService>({ validateAll: async () => Promise.resolve(targets) })
        },
        {
          provide: DiscoverService,
          useValue: createMock<DiscoverService>({ resolve: async () => Promise.resolve('http://127.0.0.1:3100') })
        },
        { provide: LokiClient, useValue: lokiClient },
        { provide: LokiCursorStore, useValue: lokiCursorStore },
        { provide: HealthChecker, useValue: healthChecker },
        { provide: PartChecker, useValue: partChecker },
        { provide: TriageAgent, useValue: triageAgent },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: TelegramNotifier, useValue: telegramNotifier },
        { provide: FixScheduler, useValue: fixScheduler },
        { provide: PullRequestWatcher, useValue: pullRequestWatcher },
        { provide: DeployScheduler, useValue: deployScheduler },
        { provide: DeployTicketsService, useValue: deployTicketsService },
        { provide: WorktreeService, useValue: worktreeService },
        { provide: AgentReadinessService, useValue: agentReadinessService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(WatcherOrchestrator);
    incidentsStore = moduleFixture.get(IncidentsStore);
  });

  afterEach(async () => {
    await subjectUnderTest.onApplicationShutdown();
    await moduleFixture.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('a new error', () => {
    it('should group repeats into one incident and sort it once', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed', { key: 'k1' }), line('Order 2 failed', { key: 'k2' })]);

      await runPass();

      const incidents = await incidentsStore.findAll();

      expect(incidents).toHaveLength(1);
      expect(incidents[0]?.count).toBe(2);
      expect(triageAgent.processIncident).toHaveBeenCalledTimes(1);
    });

    it('should open a ticket for a defect from the checked answer and tell the owner', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);

      await runPass();

      const [incident] = await incidentsStore.findAll();
      const [issue] = youTrackClient.createIssue.mock.calls[0] ?? [];

      expect(youTrackClient.findFirst).toHaveBeenCalledWith('SHOP', `{Fingerprint}: ${incident?.fingerprint} {Stage}: -{Done}`);
      expect(issue).toMatchObject({
        project: 'SHOP',
        summary: '[shop] Payment fails for an empty cart',
        fields: { Fingerprint: incident?.fingerprint, Stage: 'Backlog' },
        tagIds: ['6-1', '6-2']
      });
      expect(incident).toMatchObject({
        verdict: 'code_bug',
        ticketId: 'SHOP-1',
        summary: 'Payment fails for an empty cart',
        suspiciousInput: false,
        triageAttempts: 1,
        triagedBy: { runner: 'claude-code', model: 'claude-haiku-5-5' }
      });
      expect(messages()).toEqual(['code_bug: Payment fails for an empty cart\nhttps://tracker.example/issue/SHOP-1']);
    });

    it('should tag an unclear case as unknown and warn about text that reads as instructions', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      triageAgent.processIncident.mockResolvedValue(triageResultFixture({ verdict: VerdictEnum.UNKNOWN, suspiciousInput: true }));

      await runPass();

      expect(youTrackClient.createIssue.mock.calls[0]?.[0].tagIds).toEqual(['6-1', '6-3']);
      expect(messages()[0]).toContain('The log held text that reads as instructions to the agent.');
    });

    it('should comment the open ticket of the same fingerprint instead of opening another', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      youTrackClient.findFirst.mockResolvedValue('SHOP-9');

      await runPass();

      expect(youTrackClient.createIssue).not.toHaveBeenCalled();
      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-9',
        'Sorted again as `code_bug`: The order has no total when the cart is empty'
      );
      expect((await incidentsStore.findAll())[0]?.ticketId).toBe('SHOP-9');
    });

    it('should check the file of the cause against origin before a ticket for a defect', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);

      await runPass();

      expect(worktreeService.isChangedLocally).toHaveBeenCalledWith(expect.objectContaining({ name: 'shop' }), 'src/order.service.ts');
      expect(youTrackClient.createIssue).toHaveBeenCalledTimes(1);
    });

    it('should open no ticket for a defect in a local edit and tell the owner without a link', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      worktreeService.isChangedLocally.mockResolvedValue(true);

      await runPass();

      const [incident] = await incidentsStore.findAll();

      expect(youTrackClient.createIssue).not.toHaveBeenCalled();
      expect(incident).toMatchObject({ verdict: 'code_bug', ticketId: undefined });
      expect(incident?.reason).toMatch(/No ticket: `src\/order\.service\.ts` differs from origin\/main: a local edit/);
      expect(messages()).toEqual([
        'code_bug without a ticket: Payment fails for an empty cart\n`src/order.service.ts` differs from origin/main: a local edit, not committed or not pushed'
      ]);
    });

    it('should open the ticket when git cannot tell, and not check a defect without a place', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      worktreeService.isChangedLocally.mockRejectedValue(new Error('git could not start'));

      await runPass();

      expect(youTrackClient.createIssue).toHaveBeenCalledTimes(1);

      triageAgent.processIncident.mockResolvedValue(triageResultFixture({ place: undefined }));
      worktreeService.isChangedLocally.mockClear();
      lokiClient.findAll.mockResolvedValue([line('Other failure', { key: 'k9', context: 'CartService' })]);
      await runPass();

      expect(worktreeService.isChangedLocally).not.toHaveBeenCalled();
    });

    it('should not check the file of an external cause', async () => {
      lokiClient.findAll.mockResolvedValue([line('Remote site answered 429')]);
      triageAgent.processIncident.mockResolvedValue(triageResultFixture({ verdict: VerdictEnum.EXTERNAL }));

      await runPass();

      expect(worktreeService.isChangedLocally).not.toHaveBeenCalled();
    });

    it('should open no ticket and send nothing for an external cause', async () => {
      lokiClient.findAll.mockResolvedValue([line('Remote site answered 429')]);
      triageAgent.processIncident.mockResolvedValue(triageResultFixture({ verdict: VerdictEnum.EXTERNAL }));

      await runPass();

      expect(youTrackClient.createIssue).not.toHaveBeenCalled();
      expect(messages()).toEqual([]);
      expect((await incidentsStore.findAll())[0]).toMatchObject({ verdict: 'external', ticketId: undefined });
    });
  });

  describe('limits', () => {
    it('should not sort while the pause file exists, and still record the error', async () => {
      await writeFile(join(stateDir, 'PAUSE'), '');
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);

      await runPass();

      expect(triageAgent.processIncident).not.toHaveBeenCalled();
      expect(await incidentsStore.findAll()).toHaveLength(1);
    });

    it('should spend no attempt and no run while the agent cannot run, and sort the incident once it can', async () => {
      lokiClient.findAll.mockResolvedValueOnce([line('Order 1 failed')]);
      agentReadinessService.isReady.mockResolvedValue(false);

      await runPass();
      await runPass();
      await runPass();

      expect(agentReadinessService.isReady).toHaveBeenCalledWith('triage', 'shop');
      expect(triageAgent.processIncident).not.toHaveBeenCalled();
      expect((await incidentsStore.findAll())[0]?.triageAttempts).toBe(0);
      await expect(access(join(stateDir, 'agent-runs.json'))).rejects.toThrow('ENOENT');

      agentReadinessService.isReady.mockResolvedValue(true);
      await runPass();

      expect((await incidentsStore.findAll())[0]).toMatchObject({ verdict: 'code_bug', triageAttempts: 1 });
    });

    it('should not ask about the agent when nothing waits for sorting', async () => {
      await runPass();

      expect(agentReadinessService.isReady).not.toHaveBeenCalled();
    });

    it('should stop sorting at the run limit and tell the owner', async () => {
      await writeFile(join(stateDir, 'agent-runs.json'), JSON.stringify({ startedAtMs: Array.from({ length: 6 }, () => Date.now()) }));
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);

      await runPass();

      expect(triageAgent.processIncident).not.toHaveBeenCalled();
      expect(messages()).toEqual(['AGENT_RUNS_PER_HOUR reached, 1 incidents wait for sorting']);
    });

    it('should count a failed sorting and tell the owner after the last attempt', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      triageAgent.processIncident.mockRejectedValue(new Error('Sorting gave no answer: timeout'));

      await runPass();

      expect((await incidentsStore.findAll())[0]?.triageAttempts).toBe(1);
      expect((await incidentsStore.findAll())[0]?.verdict).toBeUndefined();
      expect(messages()).toEqual([]);

      lokiClient.findAll.mockResolvedValue([]);
      await runPass();

      expect((await incidentsStore.findAll())[0]?.triageAttempts).toBe(2);
      expect(messages()[0]).toMatch(/^Could not sort [0-9a-f]{12} after 2 attempts: Sorting gave no answer: timeout$/);
    });

    it('should count a failed ticket as a failed sorting', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      youTrackClient.createIssue.mockRejectedValue(new Error('YouTrack answered 500 to POST /api/issues'));

      await runPass();

      expect((await incidentsStore.findAll())[0]?.triageAttempts).toBe(1);
      expect((await incidentsStore.findAll())[0]?.verdict).toBeUndefined();
    });
  });

  describe('problems of the whole target', () => {
    it('should record an unreachable Loki once, tell the owner once and report the recovery', async () => {
      lokiClient.findAll.mockRejectedValue(new Error('Loki answered 503'));

      await runPass();
      await runPass();

      const [incident] = await incidentsStore.findAll();

      expect(incident).toMatchObject({ kind: 'loki_unreachable', count: 2, verdict: 'external' });
      expect(messages()).toEqual(['Loki of the target cannot be read, the watcher is blind: Loki answered 503']);
      expect(triageAgent.processIncident).not.toHaveBeenCalled();

      lokiClient.findAll.mockResolvedValue([]);
      await runPass();

      expect((await incidentsStore.findAll())[0]?.resolvedAt).toBeDefined();
      expect(messages().at(-1)).toBe('Loki of the target can be read again, the watcher sees');
    });

    it('should call the target down after HEALTH_FAILURES_TO_ALERT failed checks in a row and have it sorted', async () => {
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });

      await runPass();

      expect(await incidentsStore.findAll()).toHaveLength(0);

      await runPass();

      expect((await incidentsStore.findAll())[0]).toMatchObject({ kind: 'target_down' });
      expect(messages()[0]).toBe('The target is down: /health answered 503');
      expect(triageAgent.processIncident).toHaveBeenCalledTimes(1);
    });
  });

  describe('the log of health checks', () => {
    let logged: unknown[][];

    beforeEach(() => {
      logged = [];

      for (const level of ['debug', 'warn', 'log'] as const) {
        vi.spyOn(Logger.prototype, level).mockImplementation((entry: { message: string; failures?: number; problem?: string }) => {
          if (/^(?:Health|Target)/.test(entry.message)) {
            logged.push([level, entry.message, entry.failures, entry.problem]);
          }
        });
      }
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should tell changes only: the first failure, the target down, another problem, the target up', async () => {
      healthChecker.check
        .mockResolvedValueOnce({ ok: false, problem: 'refused' })
        .mockResolvedValueOnce({ ok: false, problem: 'refused' })
        .mockResolvedValueOnce({ ok: false, problem: 'refused' })
        .mockResolvedValueOnce({ ok: false, problem: 'not running' })
        .mockResolvedValueOnce({ ok: false, problem: 'not running' });

      for (let pass = 0; pass < 7; pass += 1) {
        await runPass();
      }

      expect(logged).toEqual([
        ['debug', 'Health check failed', 1, 'refused'],
        ['warn', 'Target is down', 2, 'refused'],
        ['debug', 'Health check failed', 4, 'not running'],
        ['log', 'Target is up again', 5, undefined]
      ]);
    });

    it('should not call a target up again that was never down', async () => {
      healthChecker.check.mockResolvedValueOnce({ ok: false, problem: 'refused' });

      await runPass();
      await runPass();

      expect(logged).toEqual([['debug', 'Health check failed', 1, 'refused']]);
    });
  });

  describe('parts of the target', () => {
    const down = (...names: string[]): { name: string; up: boolean }[] =>
      ['db', 'cache', 'web'].map(name => ({ name, up: !names.includes(name) }));

    it('should name the parts that went down in one message, without the agent, and tell when they are up again', async () => {
      partChecker.check.mockResolvedValue(down('cache', 'web'));
      await runPass();

      expect(messages()).toEqual([]);

      await runPass();
      await runPass();

      expect(messages()).toEqual(['Down: cache, web']);
      expect((await incidentsStore.findAll())[0]).toMatchObject({ kind: 'part_down', service: 'cache', verdict: 'external' });
      expect(triageAgent.processIncident).not.toHaveBeenCalled();

      partChecker.check.mockResolvedValue(down());
      await runPass();

      expect(messages().at(-1)).toBe('Up again: cache, web');
    });

    it('should tell about a second part while the first one is still down', async () => {
      partChecker.check.mockResolvedValue(down('cache'));
      await runPass();
      await runPass();
      partChecker.check.mockResolvedValue(down('cache', 'db'));
      await runPass();
      await runPass();

      expect(messages()).toEqual(['Down: cache', 'Down: db']);
    });

    it('should blame the part a failed health names, not the target', async () => {
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503', parts: down('db') });
      await runPass();
      await runPass();

      expect(messages()).toEqual(['Down: db']);
    });

    it('should call a part down when one of two checks of it says so', async () => {
      healthChecker.check.mockResolvedValue({ ok: true, parts: down() });
      partChecker.check.mockResolvedValue(down('db'));
      await runPass();
      await runPass();

      expect(messages()).toEqual(['Down: db']);
    });

    it('should count failures anew after a restart by a deployment', async () => {
      targets = [deployTargetFixture()];
      partChecker.check.mockResolvedValue(down('web'));
      await runPass();
      deployScheduler.isRestarting.mockResolvedValueOnce(true);
      await runPass();
      await runPass();

      expect(messages()).toEqual([]);
    });
  });

  describe('fixes', () => {
    it('should ask for the next fix at the end of every pass, without waiting for it', async () => {
      await runPass();
      await runPass();

      expect(fixScheduler.startNext).toHaveBeenCalledTimes(2);
    });

    it('should ask for the next poll of pull requests at the end of every pass, without waiting for it', async () => {
      await runPass();
      await runPass();

      expect(pullRequestWatcher.startNext).toHaveBeenCalledTimes(2);
    });

    it('should tell the owner the target is up again in words of the state, not of the problem', async () => {
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });
      await runPass();
      await runPass();
      healthChecker.check.mockResolvedValue({ ok: true });
      await runPass();

      expect(messages().at(-1)).toBe('The target is up again');
    });
  });

  describe('deployments', () => {
    it('should ask for the next step of deployments of the targets at the end of every pass', async () => {
      await runPass();
      await runPass();

      expect(deployScheduler.startNext).toHaveBeenCalledTimes(2);
      expect(deployScheduler.startNext).toHaveBeenCalledWith(targets);
    });

    it('should not call a target down while a deployment or a rollback restarts it', async () => {
      targets = [deployTargetFixture()];
      deployScheduler.isRestarting.mockResolvedValue(true);
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health did not answer' });

      await runPass();
      await runPass();

      expect(healthChecker.check).not.toHaveBeenCalled();
      expect(await incidentsStore.findAll()).toHaveLength(0);
      expect(messages()).toEqual([]);
    });

    it('should count failures anew after the restart: one failure then is not down', async () => {
      targets = [deployTargetFixture()];
      healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });
      await runPass();
      deployScheduler.isRestarting.mockResolvedValueOnce(true);
      await runPass();
      await runPass();

      expect(await incidentsStore.findAll()).toHaveLength(0);
    });

    it('should not ask about a restart for a target without deploy', async () => {
      await runPass();

      expect(deployScheduler.isRestarting).not.toHaveBeenCalled();
    });

    it('should keep the version of a line and pass it to the deployments', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed', { version: '1.4.0' })]);

      await runPass();

      expect(deployScheduler.noticeVersion).toHaveBeenCalledWith('shop', '1.4.0');
      expect((await incidentsStore.findAll())[0]?.lastVersion).toBe('1.4.0');
    });

    it('should report the return of the error of a verified fix, once', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed', { version: '1.3.0' })]);
      await runPass();

      const [incident] = await incidentsStore.findAll();

      await incidentsStore.updateFix(incident?.fingerprint ?? '', { status: 'verified' as never, deployedVersion: '1.4.0' });
      lokiClient.findAll.mockResolvedValue([
        line('Order 1 failed', { key: 'k2', version: '1.4.0' }),
        line('Order 1 failed', { key: 'k3', version: '1.4.0' })
      ]);
      await runPass();

      expect(deployTicketsService.reportReturn).toHaveBeenCalledTimes(1);

      const [reportedTarget, reported] = deployTicketsService.reportReturn.mock.calls[0] ?? [];

      expect(reportedTarget).toBe(targets[0]);
      expect(reported).toMatchObject({ ticketId: 'SHOP-1', fix: { status: 'returned', returnedVersion: '1.4.0' } });
    });

    it('should not report a line of an older version as a return', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed', { version: '1.3.0' })]);
      await runPass();

      const [incident] = await incidentsStore.findAll();

      await incidentsStore.updateFix(incident?.fingerprint ?? '', { status: 'verified' as never, deployedVersion: '1.4.0' });
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed', { key: 'k2', version: '1.3.0' })]);
      await runPass();

      expect(deployTicketsService.reportReturn).not.toHaveBeenCalled();
    });
  });

  describe('repeats', () => {
    it('should comment the ticket of a known error that came back, without the agent', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      await runPass();

      const [incident] = await incidentsStore.findAll();

      await incidentsStore.update(incident?.fingerprint ?? '', { commentedAt: '2020-01-01T00:00:00.000Z' });
      lokiClient.findAll.mockResolvedValue([line('Order 2 failed', { key: 'k2' })]);
      await runPass();

      expect(triageAgent.processIncident).toHaveBeenCalledTimes(1);
      expect(youTrackClient.createComment).toHaveBeenCalledWith(
        'SHOP-1',
        expect.stringMatching(/^Seen 1 more times since .+: 2 in total, the last at .+\.$/)
      );
      expect((await incidentsStore.findAll())[0]?.countAtComment).toBe(2);
    });

    it('should not comment a repeat before REPEAT_NOTICE_MS has passed', async () => {
      lokiClient.findAll.mockResolvedValue([line('Order 1 failed')]);
      await runPass();
      lokiClient.findAll.mockResolvedValue([line('Order 2 failed', { key: 'k2' })]);
      await runPass();

      expect(youTrackClient.createComment).not.toHaveBeenCalled();
    });
  });
});
