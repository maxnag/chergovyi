import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import { FixPipeline } from '../../fix/services/fix.pipeline.js';
import { FixStatusEnum } from '../../incidents/enums/fix-status.enum.js';
import { VerdictEnum } from '../../incidents/enums/verdict.enum.js';
import { runsOf } from '../../incidents/helpers/fix-runs.helper.js';
import { countOpenFixes } from '../../incidents/helpers/open-fixes.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { RunKindEnum } from '../../limits/enums/run-kind.enum.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { AgentReadinessService } from './agent-readiness.service.js';

/**
 * An incident a fix may start for: a `code_bug` with a ticket whose fix never ran or is due again
 */
interface IFixCandidate extends IIncident {
  /**
   * Readable id of its ticket
   *
   * @var {string}
   */
  readonly ticketId: string;
}

/**
 * Starts fixes outside the pass of the watcher, one at a time: a fix runs for many minutes, and the watcher keeps
 * reading Loki and checking health meanwhile. A fix starts only for a target with `fix`, without the pause file, while
 * the agent can run, within `FIX_RUNS_PER_DAY` and while the target has fewer than `FIX_MAX_OPEN` open fixes by the journal (committed,
 * or in an open pull request). When the watcher shuts down, the fix in progress is aborted and recorded as interrupted
 */
@Injectable()
export class FixScheduler implements OnApplicationShutdown {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(FixScheduler.name);

  /**
   * The fix in progress
   *
   * @var {Promise<void> | undefined}
   */
  private running: Promise<void> | undefined;

  /**
   * Aborts the fix in progress when the watcher shuts down
   *
   * @var {AbortController}
   */
  private readonly shutdown = new AbortController();

  /**
   * Moment this watcher started: a fix still `planned` from before it was abandoned by a process that died
   *
   * @var {number}
   */
  private readonly startedAtMs = Date.now();

  /**
   * @param {FixPipeline} fixPipeline
   * @param {IncidentsStore} incidentsStore
   * @param {LimitsService} limitsService
   * @param {TargetsService} targetsService
   * @param {AgentReadinessService} agentReadinessService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly fixPipeline: FixPipeline,
    private readonly incidentsStore: IncidentsStore,
    private readonly limitsService: LimitsService,
    private readonly targetsService: TargetsService,
    private readonly agentReadinessService: AgentReadinessService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Start the next fix unless one is running; returns at once
   *
   * @returns {void}
   */
  startNext(): void {
    if (this.running || this.shutdown.signal.aborted) {
      return;
    }

    this.running = this.processNext()
      .catch((error: unknown) =>
        this.logger.error(
          { message: 'Fix scheduling failed', exception_type: (error as Error).name, error_message: (error as Error).message },
          (error as Error).stack
        )
      )
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * Abort the fix in progress and wait for it to record its end
   *
   * @returns {Promise<void>}
   */
  async onApplicationShutdown(): Promise<void> {
    this.shutdown.abort();
    await this.running;
  }

  /**
   * Leave the incidents sorting marked as suspicious for the owner, then fix the oldest other candidate
   *
   * @returns {Promise<void>}
   */
  private async processNext(): Promise<void> {
    const targets = (await this.targetsService.findAll()).filter(target => target.fix);

    if (targets.length === 0 || (await this.limitsService.isPaused())) {
      return;
    }

    const incidents = await this.incidentsStore.findAll();
    const candidates = this.candidatesOf(incidents, targets);
    const fullTargets = new Set<string>();

    for (const incident of candidates) {
      const target = targets.find(candidate => candidate.name === incident.targetName) as ITarget;

      if (this.fixPipeline.needsOwnerAtOnce(incident)) {
        await this.fixPipeline.leaveForOwner(target, incident, 'sorting saw text in the log that reads as instructions to the agent');
        continue;
      }

      if (fullTargets.has(target.name)) {
        continue;
      }

      if (countOpenFixes(incidents, target.name) >= this.configService.get('FIX_MAX_OPEN', { infer: true })) {
        this.logger.debug({ message: 'FIX_MAX_OPEN reached', target: target.name });
        fullTargets.add(target.name);
        continue;
      }

      if (
        !(await this.agentReadinessService.isReady(AgentTaskEnum.PLAN, target.name)) ||
        !(await this.agentReadinessService.isReady(AgentTaskEnum.FIX, target.name))
      ) {
        return;
      }

      if (!(await this.limitsService.acquireRun(RunKindEnum.FIX, Date.now()))) {
        this.logger.debug({ message: 'FIX_RUNS_PER_DAY reached', waiting: candidates.length });

        return;
      }

      await this.fixPipeline.processIncident(target, incident, this.shutdown.signal);

      return;
    }
  }

  /**
   * Incidents a fix may start for, the earliest sorted first
   *
   * @param {readonly IIncident[]} incidents
   * @param {readonly ITarget[]} targets Targets with `fix`
   *
   * @returns {IFixCandidate[]}
   */
  private candidatesOf(incidents: readonly IIncident[], targets: readonly ITarget[]): IFixCandidate[] {
    const names = new Set(targets.map(target => target.name));

    return incidents
      .filter(
        (incident): incident is IFixCandidate =>
          incident.verdict === VerdictEnum.CODE_BUG && Boolean(incident.ticketId) && names.has(incident.targetName) && this.isDue(incident)
      )
      .sort((a, b) => (a.triagedAt ?? a.firstSeenAt).localeCompare(b.triagedAt ?? b.firstSeenAt));
  }

  /**
   * Whether the fix of an incident may run now: it never ran; or within `FIX_MAX_RUNS_PER_INCIDENT` its last run was
   * interrupted, abandoned by a process that died, ended `already_fixed` or `failed` before the error was seen again,
   * or its deployed fix did not help (`returned`). A fix that waits for the owner or is committed never runs again by
   * itself
   *
   * @param {IIncident} incident
   *
   * @returns {boolean}
   */
  private isDue(incident: IIncident): boolean {
    const { fix } = incident;

    if (!fix) {
      return true;
    }

    if (runsOf(fix) >= this.configService.get('FIX_MAX_RUNS_PER_INCIDENT', { infer: true })) {
      return false;
    }

    switch (fix.status) {
      case FixStatusEnum.INTERRUPTED:
      case FixStatusEnum.RETURNED:
        return true;
      case FixStatusEnum.PLANNED:
        return Date.parse(fix.startedAt) < this.startedAtMs;
      case FixStatusEnum.ALREADY_FIXED:
      case FixStatusEnum.FAILED:
        return Boolean(fix.endedAt) && incident.lastSeenAt > (fix.endedAt as string);
      default:
        return false;
    }
  }
}
