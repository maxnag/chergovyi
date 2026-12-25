import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import type { ITicketedIncident } from '../../deploy/interfaces/ticketed-incident.interface.js';
import { DeployTicketsService } from '../../deploy/services/deploy-tickets.service.js';
import { DeployScheduler } from '../../deploy/services/deploy.scheduler.js';
import { WorktreeService } from '../../fix/services/worktree.service.js';
import { tailLogFiles } from '../../health/helpers/log-tail.helper.js';
import type { IPartState } from '../../health/interfaces/part-state.interface.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { PartChecker } from '../../health/services/part.checker.js';
import { IncidentKindEnum } from '../../incidents/enums/incident-kind.enum.js';
import { VerdictEnum } from '../../incidents/enums/verdict.enum.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { RunKindEnum } from '../../limits/enums/run-kind.enum.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import { errorQuery } from '../../loki/helpers/log-entry.helper.js';
import { LokiCursorStore } from '../../loki/services/loki-cursor.store.js';
import { LokiClient } from '../../loki/services/loki.client.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { PreflightService } from '../../preflight/services/preflight.service.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { ticketDescription, ticketSummary } from '../../tickets/helpers/ticket-text.helper.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import type { ITriageResult } from '../../triage/interfaces/triage-result.interface.js';
import { TriageAgent } from '../../triage/services/triage.agent.js';
import { AgentReadinessService } from './agent-readiness.service.js';
import { FixScheduler } from './fix.scheduler.js';
import { PullRequestWatcher } from './pull-request.watcher.js';

/**
 * Nanoseconds in a millisecond
 *
 * @type {bigint}
 */
const NS_PER_MS = 1_000_000n;

/**
 * Lines of each log file attached to a target that is down
 *
 * @type {number}
 */
const TAIL_LINES = 40;

/**
 * Characters of a sample quoted in a message
 *
 * @type {number}
 */
const QUOTED_SAMPLE = 300;

/**
 * Verdicts that make a ticket
 *
 * @type {ReadonlySet<VerdictEnum>}
 */
const TICKET_VERDICTS: ReadonlySet<VerdictEnum> = new Set([VerdictEnum.CODE_BUG, VerdictEnum.UNKNOWN]);

/**
 * Words for a person about a problem of the whole target
 *
 * @type {Readonly<Record<string, string>>}
 */
const PROBLEM_TITLES: Readonly<Record<string, string>> = {
  [IncidentKindEnum.TARGET_DOWN]: 'The target is down',
  [IncidentKindEnum.LOKI_UNREACHABLE]: 'Loki of the target cannot be read, the watcher is blind'
};

/**
 * Words for a person when a problem of the whole target is over: the state now, never the title of the problem
 *
 * @type {Readonly<Record<string, string>>}
 */
const RECOVERY_TITLES: Readonly<Record<string, string>> = {
  [IncidentKindEnum.TARGET_DOWN]: 'The target is up again',
  [IncidentKindEnum.LOKI_UNREACHABLE]: 'Loki of the target can be read again, the watcher sees'
};

/**
 * Failed health checks of a target in a row
 */
interface IHealthFailures {
  /**
   * How many
   *
   * @var {number}
   */
  readonly count: number;

  /**
   * Why the last one failed
   *
   * @var {string | undefined}
   */
  readonly problem: string | undefined;
}

/**
 * The loop of the watcher: every `POLL_INTERVAL_MS` it reads the new error lines of each target from Loki and checks
 * its health, records what it found in the journal, has new incidents sorted once their grouping window has passed,
 * comments repeats on their tickets, and asks for the next fix, the next poll of pull requests and the next step of
 * deployments, which run apart from the passes. One pass runs at a time
 */
@Injectable()
export class WatcherOrchestrator implements OnApplicationBootstrap, OnApplicationShutdown {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(WatcherOrchestrator.name);

  /**
   * Targets that passed the checks
   *
   * @var {readonly ITarget[]}
   */
  private targets: readonly ITarget[] = [];

  /**
   * Timer of the loop
   *
   * @var {NodeJS.Timeout | undefined}
   */
  private timer: NodeJS.Timeout | undefined;

  /**
   * The pass in progress
   *
   * @var {Promise<void> | undefined}
   */
  private pass: Promise<void> | undefined;

  /**
   * Failed health checks in a row, by target; a target that works has none
   *
   * @var {Map<string, IHealthFailures>}
   */
  private readonly healthFailures = new Map<string, IHealthFailures>();

  /**
   * Failed checks in a row of each part, by target and part
   *
   * @var {Map<string, number>}
   */
  private readonly partFailures = new Map<string, number>();

  /**
   * Last found address of Loki, by target: the agent gets it for its Loki server
   *
   * @var {Map<string, string>}
   */
  private readonly lokiURLs = new Map<string, string>();

  /**
   * When the owner was last told the run limit is reached, in milliseconds since the epoch
   *
   * @var {number}
   */
  private limitNoticedAtMs = 0;

  /**
   * Whether the pause was already logged
   *
   * @var {boolean}
   */
  private pauseLogged = false;

  /**
   * @param {PreflightService} preflightService
   * @param {DiscoverService} discoverService
   * @param {LokiClient} lokiClient
   * @param {LokiCursorStore} lokiCursorStore
   * @param {HealthChecker} healthChecker
   * @param {PartChecker} partChecker
   * @param {IncidentsStore} incidentsStore
   * @param {LimitsService} limitsService
   * @param {AgentReadinessService} agentReadinessService
   * @param {TriageAgent} triageAgent
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   * @param {FixScheduler} fixScheduler
   * @param {PullRequestWatcher} pullRequestWatcher
   * @param {DeployScheduler} deployScheduler
   * @param {DeployTicketsService} deployTicketsService
   * @param {WorktreeService} worktreeService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly preflightService: PreflightService,
    private readonly discoverService: DiscoverService,
    private readonly lokiClient: LokiClient,
    private readonly lokiCursorStore: LokiCursorStore,
    private readonly healthChecker: HealthChecker,
    private readonly partChecker: PartChecker,
    private readonly incidentsStore: IncidentsStore,
    private readonly limitsService: LimitsService,
    private readonly agentReadinessService: AgentReadinessService,
    private readonly triageAgent: TriageAgent,
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier,
    private readonly fixScheduler: FixScheduler,
    private readonly pullRequestWatcher: PullRequestWatcher,
    private readonly deployScheduler: DeployScheduler,
    private readonly deployTicketsService: DeployTicketsService,
    private readonly worktreeService: WorktreeService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Check everything, then start the loop
   *
   * @throws {Error} When a check stops the start
   *
   * @returns {Promise<void>}
   */
  async onApplicationBootstrap(): Promise<void> {
    this.targets = await this.preflightService.validateAll();
    this.timer = setInterval(() => this.startPass(), this.configService.get('POLL_INTERVAL_MS', { infer: true }));
    this.logger.log({ message: 'Watcher started', targets: this.targets.map(target => target.name) });
    this.startPass();
  }

  /**
   * Stop the loop and wait for the pass in progress
   *
   * @returns {Promise<void>}
   */
  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.pass;
  }

  /**
   * Start a pass unless one is running
   *
   * @returns {void}
   */
  private startPass(): void {
    if (this.pass) {
      return;
    }

    this.pass = this.processPass()
      .catch((error: unknown) =>
        this.logger.error(
          { message: 'Pass failed', exception_type: (error as Error).name, error_message: (error as Error).message },
          (error as Error).stack
        )
      )
      .finally(() => {
        this.pass = undefined;
      });
  }

  /**
   * One pass over every target
   *
   * @returns {Promise<void>}
   */
  private async processPass(): Promise<void> {
    const results = await Promise.allSettled(
      this.targets.map(async target => Promise.all([this.readLoki(target), this.checkHealth(target)]))
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn({ message: 'Watching a target failed', error_message: String(result.reason) });
      }
    }

    await this.processPending();
    await this.processRepeats();
    this.fixScheduler.startNext();
    this.pullRequestWatcher.startNext();
    this.deployScheduler.startNext(this.targets);
  }

  /**
   * New error lines of a target into the journal
   *
   * @param {ITarget} target
   *
   * @returns {Promise<void>}
   */
  private async readLoki(target: ITarget): Promise<void> {
    const nowNs = BigInt(Date.now()) * NS_PER_MS;
    let fresh;

    try {
      const baseURL = await this.discoverService.resolve(target.loki.address, target.repositoryPath);
      const startNs = await this.lokiCursorStore.findStart(target.name, nowNs);
      const entries = await this.lokiClient.findAll(baseURL, errorQuery(target.loki.selector, target.loki.levels), startNs, nowNs);

      fresh = await this.lokiCursorStore.update(target.name, entries, nowNs);
      this.lokiURLs.set(target.name, baseURL);
    } catch (error) {
      this.discoverService.forget(target.loki.address, target.repositoryPath);
      await this.reportProblem(target, IncidentKindEnum.LOKI_UNREACHABLE, (error as Error).message);

      return;
    }

    await this.resolveProblem(target, IncidentKindEnum.LOKI_UNREACHABLE);

    for (const entry of fresh) {
      this.deployScheduler.noticeVersion(target.name, entry.version);

      const { incident, isNew, returned } = await this.incidentsStore.create({
        targetName: target.name,
        kind: IncidentKindEnum.LOG,
        service: entry.service,
        context: entry.context,
        exceptionType: entry.exceptionType,
        message: entry.message,
        stack: entry.stack,
        requestId: entry.requestId,
        version: entry.version,
        seenAt: new Date(entry.timestampMs)
      });

      if (returned && incident.ticketId) {
        this.logger.log({
          message: 'Error of a deployed fix came back',
          target: target.name,
          fingerprint: incident.fingerprint,
          version: entry.version
        });
        await this.deployTicketsService.reportReturn(target, incident as ITicketedIncident);
      }

      if (isNew) {
        this.logger.log({
          message: 'New incident',
          target: target.name,
          fingerprint: incident.fingerprint,
          service: incident.service,
          context: incident.context
        });
      }
    }
  }

  /**
   * One check of the health and of every part; several failures in a row make the target or the part down. A failed
   * health that names the part to blame is a problem of that part, not of the target. A restart by a deployment or a
   * rollback is expected downtime: the deployment checks its health
   *
   * @param {ITarget} target
   *
   * @returns {Promise<void>}
   */
  private async checkHealth(target: ITarget): Promise<void> {
    if (target.deploy && (await this.deployScheduler.isRestarting(target.name))) {
      this.healthFailures.delete(target.name);
      this.forgetPartFailures(target);

      return;
    }

    const [result, ownParts] = await Promise.all([this.healthChecker.check(target), this.partChecker.check(target)]);
    const namedParts = result.parts ?? [];

    await this.checkParts(target, [...namedParts, ...ownParts]);

    if (result.ok || namedParts.some(part => !part.up)) {
      this.noticeHealthy(target);
      await this.resolveProblem(target, IncidentKindEnum.TARGET_DOWN);

      return;
    }

    const failures = this.countHealthFailure(target, result.problem);

    if (failures >= this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
      const tail = await tailLogFiles(target.logFiles, TAIL_LINES);

      await this.reportProblem(
        target,
        IncidentKindEnum.TARGET_DOWN,
        tail ? `${result.problem}\n\n${tail}` : (result.problem ?? 'health check failed')
      );
    }
  }

  /**
   * Count a failed health check. The log tells changes only: the first failure, another problem, the moment the target
   * counts as down
   *
   * @param {ITarget} target
   * @param {string | undefined} problem
   *
   * @returns {number} Failures in a row
   */
  private countHealthFailure(target: ITarget, problem: string | undefined): number {
    const last = this.healthFailures.get(target.name);
    const failures = (last?.count ?? 0) + 1;

    this.healthFailures.set(target.name, { count: failures, problem });

    if (failures === this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
      this.logger.warn({ message: 'Target is down', target: target.name, failures, problem });
    } else if (!last || last.problem !== problem) {
      this.logger.debug({ message: 'Health check failed', target: target.name, failures, problem });
    }

    return failures;
  }

  /**
   * Forget the failed health checks of a target that works; the log tells it when the target was down
   *
   * @param {ITarget} target
   *
   * @returns {void}
   */
  private noticeHealthy(target: ITarget): void {
    const failures = this.healthFailures.get(target.name)?.count ?? 0;

    this.healthFailures.delete(target.name);

    if (failures >= this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
      this.logger.log({ message: 'Target is up again', target: target.name, failures });
    }
  }

  /**
   * Count the failures of each part, report the parts that are down and close the ones that work again. A part named
   * twice works only when both say so
   *
   * @param {ITarget} target
   * @param {readonly IPartState[]} parts
   *
   * @returns {Promise<void>}
   */
  private async checkParts(target: ITarget, parts: readonly IPartState[]): Promise<void> {
    const states = new Map<string, boolean>();

    for (const { name, up } of parts) {
      states.set(name, up && (states.get(name) ?? true));
    }

    const down: string[] = [];
    const working: string[] = [];

    for (const [name, isUp] of states) {
      const key = this.partKey(target, name);
      const failures = isUp ? 0 : (this.partFailures.get(key) ?? 0) + 1;

      this.partFailures.set(key, failures);

      if (isUp) {
        working.push(name);
      } else if (failures >= this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
        down.push(name);
      }
    }

    await this.reportParts(target, down);
    await this.resolveParts(target, working);
  }

  /**
   * Record the parts that are down, one incident each, and tell the owner in one message about those that are new,
   * back, or not told for a while. They are not sorted: a part that does not run is no defect of the code
   *
   * @param {ITarget} target
   * @param {readonly string[]} names
   *
   * @returns {Promise<void>}
   */
  private async reportParts(target: ITarget, names: readonly string[]): Promise<void> {
    const nowMs = Date.now();
    const noticed: string[] = [];

    for (const name of names) {
      const { incident, isNew, reopened } = await this.incidentsStore.create({
        targetName: target.name,
        kind: IncidentKindEnum.PART_DOWN,
        service: name,
        message: `${name} does not work`,
        seenAt: new Date(nowMs)
      });

      if (isNew || reopened || this.isDue(incident.noticedAt, nowMs)) {
        noticed.push(name);
        await this.incidentsStore.update(incident.fingerprint, {
          verdict: VerdictEnum.EXTERNAL,
          reason: 'A part of the target does not work; not sorted',
          noticedAt: new Date(nowMs).toISOString()
        });
      }
    }

    if (noticed.length > 0) {
      await this.telegramNotifier.send(target.name, `Down: ${sanitize(noticed.join(', '))}`);
    }
  }

  /**
   * Close the open incidents of the parts that work and tell the owner in one message
   *
   * @param {ITarget} target
   * @param {readonly string[]} names
   *
   * @returns {Promise<void>}
   */
  private async resolveParts(target: ITarget, names: readonly string[]): Promise<void> {
    const open = (await this.incidentsStore.findAll()).filter(
      incident =>
        incident.targetName === target.name &&
        incident.kind === IncidentKindEnum.PART_DOWN &&
        !incident.resolvedAt &&
        names.includes(incident.service)
    );

    for (const incident of open) {
      await this.incidentsStore.update(incident.fingerprint, { resolvedAt: new Date().toISOString() });
    }

    if (open.length > 0) {
      await this.telegramNotifier.send(target.name, `Up again: ${sanitize(open.map(incident => incident.service).join(', '))}`);
    }
  }

  /**
   * Start counting the failures of the parts of a target anew
   *
   * @param {ITarget} target
   *
   * @returns {void}
   */
  private forgetPartFailures(target: ITarget): void {
    for (const key of this.partFailures.keys()) {
      if (key.startsWith(this.partKey(target, ''))) {
        this.partFailures.delete(key);
      }
    }
  }

  /**
   * Key of a part in the counts of failures
   *
   * @param {ITarget} target
   * @param {string} name
   *
   * @returns {string}
   */
  private partKey(target: ITarget, name: string): string {
    return `${target.name}/${name}`;
  }

  /**
   * Record a problem of the whole target and tell the owner when it is new, back, or not told for a while. Loki out
   * of reach is not sorted: the agent cannot read Loki either
   *
   * @param {ITarget} target
   * @param {IncidentKindEnum} kind
   * @param {string} problem
   *
   * @returns {Promise<void>}
   */
  private async reportProblem(target: ITarget, kind: IncidentKindEnum, problem: string): Promise<void> {
    const nowMs = Date.now();
    const { incident, isNew, reopened } = await this.incidentsStore.create({
      targetName: target.name,
      kind,
      service: kind,
      message: problem,
      seenAt: new Date(nowMs)
    });
    const changes: Partial<IIncident> = {};

    if (kind === IncidentKindEnum.LOKI_UNREACHABLE && !incident.verdict) {
      Object.assign(changes, { verdict: VerdictEnum.EXTERNAL, reason: 'Loki is out of reach; not sorted' });
    }

    if (isNew || reopened || this.isDue(incident.noticedAt, nowMs)) {
      await this.telegramNotifier.send(
        target.name,
        `${PROBLEM_TITLES[kind] ?? kind}: ${sanitize(problem.split('\n')[0] ?? '').slice(0, QUOTED_SAMPLE)}`
      );
      changes.noticedAt = new Date(nowMs).toISOString();
    }

    if (Object.keys(changes).length > 0) {
      await this.incidentsStore.update(incident.fingerprint, changes);
    }
  }

  /**
   * Close the open problems of a kind and tell the owner
   *
   * @param {ITarget} target
   * @param {IncidentKindEnum} kind
   *
   * @returns {Promise<void>}
   */
  private async resolveProblem(target: ITarget, kind: IncidentKindEnum): Promise<void> {
    const open = (await this.incidentsStore.findAll()).filter(
      incident => incident.targetName === target.name && incident.kind === kind && !incident.resolvedAt
    );

    for (const incident of open) {
      await this.incidentsStore.update(incident.fingerprint, { resolvedAt: new Date().toISOString() });
      await this.telegramNotifier.send(target.name, RECOVERY_TITLES[kind] ?? `Recovered: ${kind}`);
    }
  }

  /**
   * Sort the incidents whose grouping window has passed, within the pause and the run limit. While the
   * agent cannot run they wait, and no attempt is spent
   *
   * @returns {Promise<void>}
   */
  private async processPending(): Promise<void> {
    const nowMs = Date.now();
    const windowMs = this.configService.get('GROUP_WINDOW_MS', { infer: true });
    const maxAttempts = this.configService.get('TRIAGE_MAX_ATTEMPTS', { infer: true });
    const pending = (await this.incidentsStore.findAll()).filter(
      incident => !incident.verdict && Date.parse(incident.firstSeenAt) + windowMs <= nowMs && incident.triageAttempts < maxAttempts
    );

    const [first] = pending;

    if (!first) {
      return;
    }

    if (await this.limitsService.isPaused()) {
      if (!this.pauseLogged) {
        this.logger.log({ message: 'Agent paused by the pause file', pending: pending.length });
        this.pauseLogged = true;
      }

      return;
    }

    this.pauseLogged = false;

    if (!(await this.agentReadinessService.isReady(AgentTaskEnum.TRIAGE, first.targetName))) {
      return;
    }

    for (const incident of pending) {
      const target = this.targets.find(candidate => candidate.name === incident.targetName);
      const lokiURL = this.lokiURLs.get(incident.targetName);

      if (!target || !lokiURL) {
        continue;
      }

      if (!(await this.limitsService.acquireRun(RunKindEnum.TRIAGE, Date.now()))) {
        await this.noticeLimit(target, pending.length);

        return;
      }

      await this.triage(target, incident, lokiURL);
    }
  }

  /**
   * Sort one incident and keep the outcome
   *
   * @param {ITarget} target
   * @param {IIncident} incident
   * @param {string} lokiURL
   *
   * @returns {Promise<void>}
   */
  private async triage(target: ITarget, incident: IIncident, lokiURL: string): Promise<void> {
    const startedAt = new Date().toISOString();

    try {
      const result = await this.triageAgent.processIncident(target, incident, lokiURL);
      const localChange = await this.findLocalChange(target, result);
      const ticketId = TICKET_VERDICTS.has(result.verdict) && !localChange ? await this.openTicket(target, incident, result) : undefined;

      await this.incidentsStore.update(incident.fingerprint, {
        verdict: result.verdict,
        reason: localChange ? `${result.reason} No ticket: ${localChange}` : result.reason,
        summary: result.summary,
        ticketId,
        triagedAt: startedAt,
        triagedBy: { runner: result.runner, model: result.model },
        suspiciousInput: result.suspiciousInput,
        triageAttempts: incident.triageAttempts + 1,
        commentedAt: startedAt,
        countAtComment: incident.count
      });

      this.logger.log({
        message: 'Incident sorted',
        target: target.name,
        fingerprint: incident.fingerprint,
        verdict: result.verdict,
        ticket_id: ticketId,
        suspicious_input: result.suspiciousInput,
        local_change: Boolean(localChange),
        cost_usd: result.costUSD,
        runner: result.runner,
        model: result.model
      });

      if (localChange) {
        await this.telegramNotifier.send(target.name, `${result.verdict} without a ticket: ${result.summary}\n${localChange}`);
      }

      if (ticketId) {
        const warning = result.suspiciousInput ? '\nThe log held text that reads as instructions to the agent.' : '';

        await this.telegramNotifier.send(
          target.name,
          `${result.verdict}: ${result.summary}${warning}\n${this.youTrackClient.linkOf(ticketId)}`
        );
      }
    } catch (error) {
      const attempts = incident.triageAttempts + 1;

      await this.incidentsStore.update(incident.fingerprint, { triageAttempts: attempts });
      this.logger.warn({
        message: 'Sorting failed',
        target: target.name,
        fingerprint: incident.fingerprint,
        attempts,
        error_message: (error as Error).message
      });

      if (attempts >= this.configService.get('TRIAGE_MAX_ATTEMPTS', { infer: true })) {
        await this.telegramNotifier.send(
          target.name,
          `Could not sort ${incident.fingerprint} after ${attempts} attempts: ${(error as Error).message}`
        );
      }
    }
  }

  /**
   * Why a defect gets no ticket: the file of its cause differs from `origin` — an edit in the working copy that is not
   * committed or not pushed, which nobody else has and a fix could not find. Nothing for other verdicts, a defect
   * without a place, or when git cannot tell
   *
   * @param {ITarget} target
   * @param {ITriageResult} result
   *
   * @returns {Promise<string | undefined>}
   */
  private async findLocalChange(target: ITarget, result: ITriageResult): Promise<string | undefined> {
    const file = result.place?.replace(/:\d+$/, '');

    if (result.verdict !== VerdictEnum.CODE_BUG || !file) {
      return undefined;
    }

    try {
      return (await this.worktreeService.isChangedLocally(target, file))
        ? `\`${file}\` differs from origin/${target.fix?.baseBranch ?? 'main'}: a local edit, not committed or not pushed`
        : undefined;
    } catch (error) {
      this.logger.warn({ message: 'Local change check failed', target: target.name, error_message: (error as Error).message });

      return undefined;
    }
  }

  /**
   * The ticket of an incident: the open one of its fingerprint gets a comment, otherwise a new one is made from the
   * checked answer of the agent
   *
   * @param {ITarget} target
   * @param {IIncident} incident
   * @param {ITriageResult} result
   *
   * @throws {Error} When YouTrack refuses or does not answer
   *
   * @returns {Promise<string>} Readable id
   */
  private async openTicket(target: ITarget, incident: IIncident, result: ITriageResult): Promise<string> {
    const { project, fingerprintField, stage, tags } = target.youTrack;
    const known = await this.youTrackClient.findFirst(
      project,
      `{${fingerprintField}}: ${incident.fingerprint} {${stage.field}}: -{${stage.done}}`
    );

    if (known) {
      await this.youTrackClient.createComment(known, `Sorted again as \`${result.verdict}\`: ${result.reason}`);

      return known;
    }

    return this.youTrackClient.createIssue({
      project,
      summary: ticketSummary(target.name, result),
      description: ticketDescription(incident, result),
      fields: { [fingerprintField]: incident.fingerprint, [stage.field]: stage.initial },
      tagIds: [tags.autofix, result.verdict === VerdictEnum.CODE_BUG ? tags.codeBug : tags.unknown]
    });
  }

  /**
   * Comment the repeats of an incident on its ticket, at most once per `REPEAT_NOTICE_MS`, without the agent
   *
   * @returns {Promise<void>}
   */
  private async processRepeats(): Promise<void> {
    const nowMs = Date.now();
    const due = (await this.incidentsStore.findAll()).filter(
      incident => incident.ticketId && incident.count > (incident.countAtComment ?? 0) && this.isDue(incident.commentedAt, nowMs)
    );

    for (const incident of due) {
      const since = incident.countAtComment ?? 0;
      const text = `Seen ${incident.count - since} more times since ${incident.commentedAt ?? incident.firstSeenAt}: ${incident.count} in total, the last at ${incident.lastSeenAt}.`;

      try {
        await this.youTrackClient.createComment(incident.ticketId as string, text);
        await this.incidentsStore.update(incident.fingerprint, {
          commentedAt: new Date(nowMs).toISOString(),
          countAtComment: incident.count
        });
      } catch (error) {
        this.logger.warn({ message: 'Ticket comment failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
      }
    }
  }

  /**
   * Tell the owner the run limit stopped sorting, at most once per `REPEAT_NOTICE_MS`
   *
   * @param {ITarget} target
   * @param {number} pending
   *
   * @returns {Promise<void>}
   */
  private async noticeLimit(target: ITarget, pending: number): Promise<void> {
    const nowMs = Date.now();

    this.logger.log({ message: 'Run limit reached', pending });

    if (nowMs - this.limitNoticedAtMs >= this.configService.get('REPEAT_NOTICE_MS', { infer: true })) {
      this.limitNoticedAtMs = nowMs;
      await this.telegramNotifier.send(target.name, `AGENT_RUNS_PER_HOUR reached, ${pending} incidents wait for sorting`);
    }
  }

  /**
   * Whether a repeated notice is due
   *
   * @param {string | undefined} lastAt Moment of the last notice
   * @param {number} nowMs
   *
   * @returns {boolean}
   */
  private isDue(lastAt: string | undefined, nowMs: number): boolean {
    return !lastAt || nowMs - Date.parse(lastAt) >= this.configService.get('REPEAT_NOTICE_MS', { infer: true });
  }
}
