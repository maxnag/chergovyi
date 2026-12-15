import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { compareVersions, versionOf } from '../../../common/helpers/version.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { matchesAny } from '../../fix/helpers/diff-gate.helper.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { FixStatusEnum } from '../../incidents/enums/fix-status.enum.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { DeployStatusEnum } from '../enums/deploy-status.enum.js';
import { VERSIONED_MANIFEST_PATHS, deployRefusalOf, isVersionBump } from '../helpers/deploy-gate.helper.js';
import { carriesMerge, newestReleaseBefore, newestReleaseWithFix } from '../helpers/release-tag.helper.js';
import type { IDeployStepResult } from '../interfaces/deploy-step-result.interface.js';
import type { IReleaseTag } from '../interfaces/release-tag.interface.js';
import type { ITicketedIncident } from '../interfaces/ticketed-incident.interface.js';
import type { IDeployRecord } from '../schemas/deploy-record.schema.js';
import { DeployTicketsService } from './deploy-tickets.service.js';
import { DeployRunner } from './deploy.runner.js';
import { DeploysStore } from './deploys.store.js';
import { ProjectCopyService } from './project-copy.service.js';

/**
 * Characters of a commit id that name it in a stash message
 *
 * @type {number}
 */
const SHORT_COMMIT = 12;

/**
 * Statuses of a deployment during which the target restarts: its health is checked by the deployment, not the pass
 *
 * @type {ReadonlySet<DeployStatusEnum>}
 */
const RESTARTING: ReadonlySet<DeployStatusEnum> = new Set([DeployStatusEnum.DEPLOYING, DeployStatusEnum.ROLLING_BACK]);

/**
 * Statuses of a fix a rollback takes back: in the release, before or after its start
 *
 * @type {ReadonlySet<FixStatusEnum>}
 */
const ROLLED_BACK_FROM: ReadonlySet<FixStatusEnum> = new Set([FixStatusEnum.MERGED, FixStatusEnum.DEPLOYED]);

/**
 * Statuses of a merged fix that waits for its release: merged, or held for the owner by a refused release. A fix gets
 * `needs_owner` after its merge only from a refused release, so the gate is checked again on every pass
 *
 * @type {ReadonlySet<FixStatusEnum>}
 */
const WAITING_FOR_RELEASE: ReadonlySet<FixStatusEnum> = new Set([FixStatusEnum.MERGED, FixStatusEnum.NEEDS_OWNER]);

/**
 * A merged fix that waits for its release
 */
interface IMergedIncident extends ITicketedIncident {
  /**
   * Its fix, merged
   *
   * @var {NonNullable<IIncident['fix']> & { mergedAt: string }}
   */
  readonly fix: NonNullable<IIncident['fix']> & { readonly mergedAt: string };
}

/**
 * Deploys the releases that carry merged fixes into the folder of the project and watches their start, outside the
 * pass of the watcher and one deployment per target at a time:
 *
 * - a merged fix waits for a tag of `deploy.tagPattern` on `origin/<baseBranch>` made not earlier than its merge; the
 *   newest such tag is deployed, with everything it carries;
 * - a release that changes the owner's files (migrations), or a lock of dependencies without `deploy.install`, waits
 *   for the owner, a manifest that changes only its version aside; the gate is checked again on every pass, the owner
 *   hears only a new reason; changes of the folder go into a stash first;
 * - the start phase lasts `DEPLOY_START_WATCH_MS` from the first passed health; a start without health within
 *   `DEPLOY_START_TIMEOUT_MS`, or failing health `HEALTH_FAILURES_TO_ALERT` times in a row, rolls the release back and
 *   stops deployments of the target until `pnpm deploy:resume`;
 * - the pause file stops new deployments only: a start phase and a rollback go on;
 * - a deployment interrupted by a restart of the watcher is checked by health and rolled back when it fails
 */
@Injectable()
export class DeployScheduler implements OnApplicationShutdown {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(DeployScheduler.name);

  /**
   * The work in progress, by target
   *
   * @var {Map<string, Promise<void>>}
   */
  private readonly running = new Map<string, Promise<void>>();

  /**
   * Failed health checks in a row in the start phase, by target
   *
   * @var {Map<string, number>}
   */
  private readonly healthFailures = new Map<string, number>();

  /**
   * Newest `service_version` seen in the log lines, by target
   *
   * @var {Map<string, string>}
   */
  private readonly newestVersions = new Map<string, string>();

  /**
   * @param {DeployRunner} deployRunner
   * @param {DeployTicketsService} deployTicketsService
   * @param {ProjectCopyService} projectCopyService
   * @param {HealthChecker} healthChecker
   * @param {LimitsService} limitsService
   * @param {DeploysStore} deploysStore
   * @param {IncidentsStore} incidentsStore
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly deployRunner: DeployRunner,
    private readonly deployTicketsService: DeployTicketsService,
    private readonly projectCopyService: ProjectCopyService,
    private readonly healthChecker: HealthChecker,
    private readonly limitsService: LimitsService,
    private readonly deploysStore: DeploysStore,
    private readonly incidentsStore: IncidentsStore,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Start the work of every target with `deploy` that has none running; returns at once
   *
   * @param {readonly ITarget[]} targets
   *
   * @returns {void}
   */
  startNext(targets: readonly ITarget[]): void {
    for (const target of targets.filter(candidate => candidate.deploy && !this.running.has(candidate.name))) {
      const work = this.processTarget(target)
        .catch((error: unknown) =>
          this.logger.error(
            {
              message: 'Deployment work failed',
              target: target.name,
              exception_type: (error as Error).name,
              error_message: (error as Error).message
            },
            (error as Error).stack
          )
        )
        .finally(() => {
          this.running.delete(target.name);
        });

      this.running.set(target.name, work);
    }
  }

  /**
   * Wait for the work in progress: a deployment is never left half done on purpose
   *
   * @returns {Promise<void>}
   */
  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled(this.running.values());
  }

  /**
   * Whether a target restarts by a deployment or a rollback: its downtime is expected
   *
   * @param {string} targetName
   *
   * @returns {Promise<boolean>}
   */
  async isRestarting(targetName: string): Promise<boolean> {
    const record = await this.deploysStore.findOne(targetName);

    return Boolean(record && RESTARTING.has(record.status));
  }

  /**
   * Remember the version of a log line: a version newer than the deployed one means production left it
   *
   * @param {string} targetName
   * @param {string | undefined} version
   *
   * @returns {void}
   */
  noticeVersion(targetName: string, version: string | undefined): void {
    const known = this.newestVersions.get(targetName);

    if (version && versionOf(version) && (!known || compareVersions(version, known) > 0)) {
      this.newestVersions.set(targetName, version);
    }
  }

  /**
   * The next step of a target: go on with a deployment the watcher left, watch a start phase, or deploy a release
   *
   * @param {ITarget} target A target with `deploy`
   *
   * @returns {Promise<void>}
   */
  private async processTarget(target: ITarget): Promise<void> {
    const record = await this.deploysStore.findOne(target.name);

    switch (record?.status) {
      case DeployStatusEnum.DEPLOYING:
        return this.resumeDeploying(target, record);
      case DeployStatusEnum.ROLLING_BACK:
        return this.resumeRollingBack(target, record);
      case DeployStatusEnum.STARTING:
        return this.watchStart(target, record);
      default:
        break;
    }

    if (record?.stopped || (await this.limitsService.isPaused())) {
      return;
    }

    await this.startDeploy(target);
  }

  /**
   * Deploy the newest release that carries a merged fix
   *
   * @param {ITarget} target
   *
   * @returns {Promise<void>}
   */
  private async startDeploy(target: ITarget): Promise<void> {
    const waiting = (await this.incidentsStore.findAll()).filter(
      (incident): incident is IMergedIncident =>
        incident.targetName === target.name &&
        Boolean(incident.ticketId) &&
        Boolean(incident.fix?.mergedAt) &&
        WAITING_FOR_RELEASE.has((incident.fix as NonNullable<IIncident['fix']>).status)
    );

    if (waiting.length === 0) {
      return;
    }

    await this.projectCopyService.fetchTags(target);

    const tags = await this.projectCopyService.findReleaseTags(target);
    const release = newestReleaseWithFix(
      tags,
      waiting.map(incident => incident.fix.mergedAt)
    );

    if (!release) {
      this.logger.debug({ message: 'Merged fixes wait for a release', target: target.name, waiting: waiting.length });

      return;
    }

    const fixes = waiting.filter(incident => carriesMerge(release, incident.fix.mergedAt));
    const head = await this.projectCopyService.findHead(target);
    const running = tags.find(tag => tag.commit === head.commit);

    if (running && compareVersions(release.version, running.version) <= 0) {
      await this.releaseOwnerHold(target, fixes);
      await this.markAlreadyRunning(target, release, running, fixes);

      return;
    }

    const changed = await this.projectCopyService.findChangedFiles(target, head.commit, release.commit);
    const refusal = deployRefusalOf(
      await this.withoutVersionBumps(target, head.commit, release.commit, changed),
      target.fix?.ownerPaths ?? [],
      (target.deploy?.install.length ?? 0) > 0
    );
    const folderVersion = running?.tag ?? head.branch ?? head.commit.slice(0, SHORT_COMMIT);

    if (refusal) {
      await this.refuse(
        target,
        fixes,
        `merged, but ${release.tag} is not deployed by itself: compared with ${folderVersion} in the folder, ${refusal}`
      );

      return;
    }

    let stash: IDeployRecord['stash'];

    if (await this.projectCopyService.isDirty(target)) {
      stash = { message: `chergovyi: before ${release.tag} (${head.branch ?? head.commit.slice(0, SHORT_COMMIT)})`, branch: head.branch };

      try {
        await this.projectCopyService.stash(target, stash.message);
      } catch (error) {
        await this.refuse(
          target,
          fixes,
          `merged, but ${release.tag} is not deployed by itself: the changes of the folder could not be stashed: ${(error as Error).message}`
        );

        return;
      }
    }

    await this.releaseOwnerHold(target, fixes);

    const rollbackTo = running ?? newestReleaseBefore(tags, release.version);
    const record = await this.deploysStore.save({
      targetName: target.name,
      status: DeployStatusEnum.DEPLOYING,
      version: release.version,
      tag: release.tag,
      commit: release.commit,
      previousVersion: running?.version,
      previousRef: rollbackTo?.tag ?? head.commit,
      fingerprints: fixes.map(incident => incident.fingerprint),
      stash,
      startedAt: new Date().toISOString(),
      stopped: false
    });

    this.logger.log({
      message: 'Deployment started',
      target: target.name,
      version: release.version,
      previous_version: running?.version,
      fixes: record.fingerprints.length,
      stashed: Boolean(stash)
    });

    const result = await this.deployRunner.processVersion(target, release.tag);

    if (!result.ok) {
      await this.rollBack(target, record, `the release did not start: ${result.problem ?? 'unknown'}`);

      return;
    }

    await this.markStarted(target, record);
  }

  /**
   * One step of the start phase: production left the release, failing health rolls it back, or the phase passed
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   *
   * @returns {Promise<void>}
   */
  private async watchStart(target: ITarget, record: IDeployRecord): Promise<void> {
    if (await this.isSuperseded(target, record)) {
      const superseded = await this.deploysStore.update(target.name, {
        status: DeployStatusEnum.SUPERSEDED,
        endedAt: new Date().toISOString()
      });

      await this.deployTicketsService.reportSuperseded(target, superseded, await this.markVerified(superseded));
      this.logger.log({ message: 'Deployment superseded', target: target.name, version: record.version });

      return;
    }

    const health = await this.healthChecker.check(target);

    if (!health.ok) {
      const failures = (this.healthFailures.get(target.name) ?? 0) + 1;

      this.healthFailures.set(target.name, failures);

      if (failures >= this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
        await this.rollBack(target, record, `health failed ${failures} times in a row in the start phase: ${health.problem ?? 'unknown'}`);
      }

      return;
    }

    this.healthFailures.set(target.name, 0);

    if (Date.now() - Date.parse(record.healthyAt ?? record.startedAt) < this.configService.get('DEPLOY_START_WATCH_MS', { infer: true })) {
      return;
    }

    const live = await this.deploysStore.update(target.name, { status: DeployStatusEnum.LIVE, endedAt: new Date().toISOString() });

    await this.deployTicketsService.reportLive(target, live, await this.markVerified(live));
    this.logger.log({ message: 'Release passed its start phase', target: target.name, version: record.version });
  }

  /**
   * A deployment the watcher left when it stopped: a release that runs and answers starts its phase, otherwise it is
   * rolled back
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   *
   * @returns {Promise<void>}
   */
  private async resumeDeploying(target: ITarget, record: IDeployRecord): Promise<void> {
    const [health, head] = await Promise.all([this.healthChecker.check(target), this.projectCopyService.findHead(target)]);

    if (health.ok && head.commit === record.commit) {
      await this.markStarted(target, record);

      return;
    }

    await this.rollBack(
      target,
      record,
      `the deployment was interrupted and the release does not answer: ${health.problem ?? 'not switched'}`
    );
  }

  /**
   * A rollback the watcher left when it stopped: a previous version that runs and answers ends it, otherwise it runs
   * again
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   *
   * @returns {Promise<void>}
   */
  private async resumeRollingBack(target: ITarget, record: IDeployRecord): Promise<void> {
    const reason = record.reason ?? 'the rollback was interrupted';
    const [health, head, previous] = await Promise.all([
      this.healthChecker.check(target),
      this.projectCopyService.findHead(target),
      this.projectCopyService.findCommit(target, record.previousRef)
    ]);

    if (health.ok && head.commit === previous) {
      await this.endRollback(target, record, reason, { ok: true });

      return;
    }

    await this.rollBack(target, record, reason);
  }

  /**
   * Roll a release back to the version before it, by the same path, and stop deployments of the target
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   * @param {string} reason
   *
   * @returns {Promise<void>}
   */
  private async rollBack(target: ITarget, record: IDeployRecord, reason: string): Promise<void> {
    const masked = sanitize(reason);
    const rolling = await this.deploysStore.update(target.name, { status: DeployStatusEnum.ROLLING_BACK, reason: masked });

    this.logger.warn({ message: 'Rolling back', target: target.name, version: record.version, to: record.previousRef, reason: masked });

    await this.endRollback(target, rolling, masked, await this.deployRunner.processVersion(target, record.previousRef));
  }

  /**
   * Record the end of a rollback, take the fixes back and tell the owner
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   * @param {string} reason Masked
   * @param {IDeployStepResult} result Of the previous version
   *
   * @returns {Promise<void>}
   */
  private async endRollback(target: ITarget, record: IDeployRecord, reason: string, result: IDeployStepResult): Promise<void> {
    const ended = await this.deploysStore.update(target.name, {
      status: result.ok ? DeployStatusEnum.ROLLED_BACK : DeployStatusEnum.FAILED,
      reason: result.ok ? reason : `${reason}; the rollback: ${result.problem ?? 'unknown'}`,
      endedAt: new Date().toISOString(),
      stopped: true
    });
    const incidents = await this.updateFixes(ended, ROLLED_BACK_FROM, { status: FixStatusEnum.ROLLED_BACK });

    if (result.ok) {
      this.logger.warn({ message: 'Release rolled back', target: target.name, version: record.version, to: record.previousRef });
    } else {
      this.logger.error({
        message: 'Rollback failed',
        target: target.name,
        version: record.version,
        to: record.previousRef,
        error_message: result.problem
      });
    }

    await this.deployTicketsService.reportRolledBack(target, ended, incidents, result.ok);
  }

  /**
   * The release started and passed health: its phase begins, its fixes are deployed
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   *
   * @returns {Promise<void>}
   */
  private async markStarted(target: ITarget, record: IDeployRecord): Promise<void> {
    const healthyAt = new Date().toISOString();
    const started = await this.deploysStore.update(target.name, { status: DeployStatusEnum.STARTING, healthyAt });
    const incidents = await this.updateFixes(started, new Set([FixStatusEnum.MERGED]), {
      status: FixStatusEnum.DEPLOYED,
      deployedVersion: record.version,
      deployedAt: healthyAt
    });

    this.healthFailures.set(target.name, 0);
    this.logger.log({ message: 'Release started', target: target.name, version: record.version });
    await this.deployTicketsService.reportStarted(target, started, incidents);
  }

  /**
   * The start phase ended without a rollback: the deployed fixes are checked for the return of their error from now on
   *
   * @param {IDeployRecord} record
   *
   * @returns {Promise<ITicketedIncident[]>}
   */
  private async markVerified(record: IDeployRecord): Promise<ITicketedIncident[]> {
    return this.updateFixes(record, new Set([FixStatusEnum.DEPLOYED]), {
      status: FixStatusEnum.VERIFIED,
      verifiedAt: new Date().toISOString()
    });
  }

  /**
   * Production already runs a version that carries the fixes: they are verified without a deployment
   *
   * @param {ITarget} target
   * @param {IReleaseTag} release
   * @param {IReleaseTag} running
   * @param {readonly IMergedIncident[]} fixes
   *
   * @returns {Promise<void>}
   */
  private async markAlreadyRunning(
    target: ITarget,
    release: IReleaseTag,
    running: IReleaseTag,
    fixes: readonly IMergedIncident[]
  ): Promise<void> {
    const now = new Date().toISOString();

    for (const incident of fixes) {
      await this.incidentsStore.updateFix(incident.fingerprint, {
        status: FixStatusEnum.VERIFIED,
        deployedVersion: release.version,
        deployedAt: now,
        verifiedAt: now
      });
    }

    this.logger.log({
      message: 'Fixes already run in production',
      target: target.name,
      version: release.version,
      running: running.version
    });
    await this.deployTicketsService.reportAlreadyRunning(target, release.tag, running.tag, fixes);
  }

  /**
   * A release is not deployed by itself: its fixes wait for the owner
   *
   * @param {ITarget} target
   * @param {readonly IMergedIncident[]} fixes
   * @param {string} reason
   *
   * @returns {Promise<void>}
   */
  private async refuse(target: ITarget, fixes: readonly IMergedIncident[], reason: string): Promise<void> {
    const masked = sanitize(reason);
    const told = fixes.filter(incident => incident.fix.status !== FixStatusEnum.NEEDS_OWNER || incident.fix.reason !== masked);

    if (told.length === 0) {
      this.logger.debug({ message: 'Deployment still refused', target: target.name, waiting: fixes.length });

      return;
    }

    for (const incident of told) {
      await this.incidentsStore.updateFix(incident.fingerprint, { status: FixStatusEnum.NEEDS_OWNER, reason: masked });
    }

    this.logger.log({ message: 'Deployment refused', target: target.name, reason: masked });
    await this.deployTicketsService.askOwner(target, told, masked);
  }

  /**
   * The release passed the gate: the fixes a refused release held for the owner are merged again, their tickets lose
   * the tag needs-owner
   *
   * @param {ITarget} target
   * @param {readonly IMergedIncident[]} fixes
   *
   * @returns {Promise<void>}
   */
  private async releaseOwnerHold(target: ITarget, fixes: readonly IMergedIncident[]): Promise<void> {
    const held = fixes.filter(incident => incident.fix.status === FixStatusEnum.NEEDS_OWNER);

    if (held.length === 0) {
      return;
    }

    for (const incident of held) {
      await this.incidentsStore.updateFix(incident.fingerprint, { status: FixStatusEnum.MERGED });
    }

    await this.deployTicketsService.clearOwnerHold(target, held);
  }

  /**
   * Changed files without the manifests whose only change is their version: a release tool raises it in every release
   *
   * @param {ITarget} target
   * @param {string} from Commit of the folder
   * @param {string} to Commit of the release
   * @param {readonly string[]} paths
   *
   * @returns {Promise<string[]>}
   */
  private async withoutVersionBumps(target: ITarget, from: string, to: string, paths: readonly string[]): Promise<string[]> {
    const bumps = await Promise.all(
      paths.map(async path => {
        if (!matchesAny(path, VERSIONED_MANIFEST_PATHS)) {
          return false;
        }

        const [before, after] = await Promise.all([
          this.projectCopyService.readFileAt(target, from, path),
          this.projectCopyService.readFileAt(target, to, path)
        ]);

        return isVersionBump(before, after);
      })
    );

    return paths.filter((_, index) => !bumps[index]);
  }

  /**
   * Whether production left the release in its start phase, not by the watcher: `HEAD` of the folder moved, or the
   * log carries a newer version. A failing git counts as staying
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   *
   * @returns {Promise<boolean>}
   */
  private async isSuperseded(target: ITarget, record: IDeployRecord): Promise<boolean> {
    const newest = this.newestVersions.get(target.name);

    if (newest && compareVersions(newest, record.version) > 0) {
      return true;
    }

    try {
      return (await this.projectCopyService.findHead(target)).commit !== record.commit;
    } catch (error) {
      this.logger.warn({ message: 'Reading HEAD of the folder failed', target: target.name, error_message: (error as Error).message });

      return false;
    }
  }

  /**
   * Change the fixes of a deployment that stand in one of the given statuses; a fix that moved on since (a new run)
   * is left alone
   *
   * @param {IDeployRecord} record
   * @param {ReadonlySet<FixStatusEnum>} from
   * @param {Partial<NonNullable<IIncident['fix']>>} changes
   *
   * @returns {Promise<ITicketedIncident[]>} The changed incidents with a ticket
   */
  private async updateFixes(
    record: IDeployRecord,
    from: ReadonlySet<FixStatusEnum>,
    changes: Partial<NonNullable<IIncident['fix']>>
  ): Promise<ITicketedIncident[]> {
    const changed: ITicketedIncident[] = [];

    for (const key of record.fingerprints) {
      const incident = await this.incidentsStore.findOne(key);

      if (!incident?.fix || !from.has(incident.fix.status)) {
        continue;
      }

      const updated = await this.incidentsStore.updateFix(key, changes);

      if (updated.ticketId) {
        changed.push(updated as ITicketedIncident);
      }
    }

    return changed;
  }
}
