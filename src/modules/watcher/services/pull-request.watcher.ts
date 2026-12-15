import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { PullRequestPublisher } from '../../fix/services/pull-request.publisher.js';
import { WorktreeService } from '../../fix/services/worktree.service.js';
import { repositoryOf } from '../../github/helpers/repository.helper.js';
import type { IPullRequest } from '../../github/interfaces/pull-request.interface.js';
import { GitHubClient } from '../../github/services/git-hub.client.js';
import { FixStatusEnum } from '../../incidents/enums/fix-status.enum.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { LimitsService } from '../../limits/services/limits.service.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';

/**
 * An incident whose fix is in an open pull request, with its ticket
 */
interface IPullRequestIncident extends IIncident {
  /**
   * Readable id of its ticket
   *
   * @var {string}
   */
  readonly ticketId: string;

  /**
   * Its fix, with the pull request
   *
   * @var {NonNullable<IIncident['fix']> & { pullRequest: { number: number, url: string } }}
   */
  readonly fix: NonNullable<IIncident['fix']> & { readonly pullRequest: { readonly number: number; readonly url: string } };
}

/**
 * Follows the fixes of targets with `fix.pullRequest`, at most every `PULL_REQUEST_POLL_MS` and apart from the pass:
 * a committed fix without a pull request is published (a repeat, or a fix committed before publishing was on); an
 * open pull request is read from GitHub. Merged: the ticket goes to Done, or waits for a release when the target
 * deploys. Closed without a merge: the fix ended, the owner decides. GitHub tells the merge, not git: a squash merge
 * leaves the branch and the base without common history. The pause file stops it as it stops fixes
 */
@Injectable()
export class PullRequestWatcher implements OnApplicationShutdown {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(PullRequestWatcher.name);

  /**
   * The poll in progress
   *
   * @var {Promise<void> | undefined}
   */
  private running: Promise<void> | undefined;

  /**
   * When the last poll started, in milliseconds since the epoch; the first pass polls at once
   *
   * @var {number}
   */
  private polledAtMs = 0;

  /**
   * @param {PullRequestPublisher} pullRequestPublisher
   * @param {WorktreeService} worktreeService
   * @param {IncidentsStore} incidentsStore
   * @param {LimitsService} limitsService
   * @param {TargetsService} targetsService
   * @param {GitHubClient} gitHubClient
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly pullRequestPublisher: PullRequestPublisher,
    private readonly worktreeService: WorktreeService,
    private readonly incidentsStore: IncidentsStore,
    private readonly limitsService: LimitsService,
    private readonly targetsService: TargetsService,
    private readonly gitHubClient: GitHubClient,
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Start a poll when one is due and none is running; returns at once
   *
   * @returns {void}
   */
  startNext(): void {
    const nowMs = Date.now();

    if (this.running || nowMs - this.polledAtMs < this.configService.get('PULL_REQUEST_POLL_MS', { infer: true })) {
      return;
    }

    this.polledAtMs = nowMs;
    this.running = this.processAll()
      .catch((error: unknown) =>
        this.logger.error(
          { message: 'Polling pull requests failed', exception_type: (error as Error).name, error_message: (error as Error).message },
          (error as Error).stack
        )
      )
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * Wait for the poll in progress
   *
   * @returns {Promise<void>}
   */
  async onApplicationShutdown(): Promise<void> {
    await this.running;
  }

  /**
   * Publish the committed fixes and read the open pull requests of every target that publishes; an error of one fix is
   * logged and the poll goes on
   *
   * @returns {Promise<void>}
   */
  private async processAll(): Promise<void> {
    const targets = (await this.targetsService.findAll()).filter(target => target.fix?.pullRequest);

    if (targets.length === 0 || (await this.limitsService.isPaused())) {
      return;
    }

    const incidents = await this.incidentsStore.findAll();

    for (const target of targets) {
      for (const incident of incidents.filter(candidate => candidate.targetName === target.name && candidate.ticketId)) {
        try {
          await this.processIncident(target, incident);
        } catch (error) {
          this.logger.warn({
            message: 'Following a pull request failed',
            target: target.name,
            fingerprint: incident.fingerprint,
            error_message: (error as Error).message
          });
        }
      }
    }
  }

  /**
   * Publish a committed fix, or read its open pull request
   *
   * @param {ITarget} target
   * @param {IIncident} incident
   *
   * @throws {Error} When git or GitHub fails
   *
   * @returns {Promise<void>}
   */
  private async processIncident(target: ITarget, incident: IIncident): Promise<void> {
    if (incident.fix?.status === FixStatusEnum.COMMITTED) {
      await this.pullRequestPublisher.publish(target, incident.fingerprint);
    } else if (this.isInPullRequest(incident)) {
      const repository = repositoryOf(await this.worktreeService.findOrigin(target));

      await this.processPullRequest(target, incident, await this.gitHubClient.findPullRequest(repository, incident.fix.pullRequest.number));
    }
  }

  /**
   * Record a merged or closed pull request; an open one changes nothing
   *
   * @param {ITarget} target
   * @param {IPullRequestIncident} incident
   * @param {IPullRequest} pullRequest
   *
   * @returns {Promise<void>}
   */
  private async processPullRequest(target: ITarget, incident: IPullRequestIncident, pullRequest: IPullRequest): Promise<void> {
    const { project, stage } = target.youTrack;
    const link = this.youTrackClient.linkOf(incident.ticketId);

    if (pullRequest.mergedAt) {
      await this.incidentsStore.updateFix(incident.fingerprint, { status: FixStatusEnum.MERGED, mergedAt: pullRequest.mergedAt });
      await this.tryTicket(incident, async () => {
        if (target.deploy) {
          await this.youTrackClient.createComment(
            incident.ticketId,
            `Pull request #${pullRequest.number} is merged (${pullRequest.mergedAt}). The fix waits for a release to be deployed.`
          );

          return;
        }

        await this.youTrackClient.createComment(
          incident.ticketId,
          `Pull request #${pullRequest.number} is merged (${pullRequest.mergedAt}).`
        );
        await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, stage.done);
      });

      const waits = target.deploy ? '; it waits for a release' : '';

      await this.telegramNotifier.send(
        target.name,
        `Fix of ${incident.ticketId} is merged: pull request #${pullRequest.number}${waits}\n${link}`
      );
      this.logger.log({
        message: 'Pull request merged',
        target: target.name,
        fingerprint: incident.fingerprint,
        pull_request: pullRequest.number
      });
    } else if (!pullRequest.isOpen) {
      await this.incidentsStore.updateFix(incident.fingerprint, { status: FixStatusEnum.CLOSED });
      await this.tryTicket(incident, async () =>
        this.youTrackClient.createComment(
          incident.ticketId,
          `Pull request #${pullRequest.number} is closed by the owner without a merge: the fix ended.`
        )
      );
      await this.telegramNotifier.send(
        target.name,
        `Pull request #${pullRequest.number} of ${incident.ticketId} is closed without a merge: the fix ended, the owner decides\n${link}`
      );
      this.logger.log({
        message: 'Pull request closed',
        target: target.name,
        fingerprint: incident.fingerprint,
        pull_request: pullRequest.number
      });
    }
  }

  /**
   * Change the ticket; a failure is logged and the poll goes on
   *
   * @param {IIncident & { ticketId: string }} incident
   * @param {() => Promise<void>} change
   *
   * @returns {Promise<void>}
   */
  private async tryTicket(incident: IIncident & { readonly ticketId: string }, change: () => Promise<void>): Promise<void> {
    try {
      await change();
    } catch (error) {
      this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
    }
  }

  /**
   * Whether an incident has a ticket and a fix in an open pull request
   *
   * @param {IIncident} incident
   *
   * @returns {boolean}
   */
  private isInPullRequest(incident: IIncident): incident is IPullRequestIncident {
    return Boolean(incident.ticketId) && incident.fix?.status === FixStatusEnum.PULL_REQUEST && Boolean(incident.fix.pullRequest);
  }
}
