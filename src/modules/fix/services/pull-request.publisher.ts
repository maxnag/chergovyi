import { Injectable, Logger } from '@nestjs/common';

import { repositoryOf } from '../../github/helpers/repository.helper.js';
import type { IPullRequest } from '../../github/interfaces/pull-request.interface.js';
import { GitHubClient } from '../../github/services/git-hub.client.js';
import { FixStatusEnum } from '../../incidents/enums/fix-status.enum.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { IncidentsStore } from '../../incidents/services/incidents.store.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { privacyFindingsOf } from '../helpers/privacy-gate.helper.js';
import { pullRequestBody, pullRequestTitle } from '../helpers/pull-request-text.helper.js';
import { OwnerHandoffService } from './owner-handoff.service.js';
import { WorktreeService } from './worktree.service.js';

/**
 * Failed attempts to push and open the pull request before the fix waits for the owner
 *
 * @type {number}
 */
const MAX_PUBLISH_ATTEMPTS = 3;

/**
 * Places of findings named in a reason; the rest are counted
 *
 * @type {number}
 */
const LISTED_FINDINGS = 10;

/**
 * An incident whose fix is committed, with its ticket
 */
interface ICommittedIncident extends IIncident {
  /**
   * Readable id of its ticket
   *
   * @var {string}
   */
  readonly ticketId: string;

  /**
   * Its fix, committed
   *
   * @var {NonNullable<IIncident['fix']>}
   */
  readonly fix: NonNullable<IIncident['fix']>;
}

/**
 * Takes a committed fix of a target with `fix.pullRequest` to a pull request on GitHub: the privacy check of the lines
 * it adds, the push of its branch, the pull request, the ticket and a message. The code publishes, never the model.
 * A failed push or request leaves the fix committed for the next poll; after `MAX_PUBLISH_ATTEMPTS` it waits for the
 * owner
 */
@Injectable()
export class PullRequestPublisher {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(PullRequestPublisher.name);

  /**
   * Fingerprints being published: the pipeline and the poll never publish one fix twice at once
   *
   * @var {Set<string>}
   */
  private readonly publishing = new Set<string>();

  /**
   * @param {WorktreeService} worktreeService
   * @param {OwnerHandoffService} ownerHandoffService
   * @param {IncidentsStore} incidentsStore
   * @param {GitHubClient} gitHubClient
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   */
  constructor(
    private readonly worktreeService: WorktreeService,
    private readonly ownerHandoffService: OwnerHandoffService,
    private readonly incidentsStore: IncidentsStore,
    private readonly gitHubClient: GitHubClient,
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier
  ) {}

  /**
   * Publish the fix of an incident, read again from the journal; nothing unless the target publishes and the fix is
   * committed. Every outcome is written to the journal
   *
   * @param {ITarget} target
   * @param {string} fingerprint
   *
   * @returns {Promise<void>}
   */
  async publish(target: ITarget, fingerprint: string): Promise<void> {
    const incident = await this.incidentsStore.findOne(fingerprint);

    if (!target.fix?.pullRequest || !this.isCommitted(incident) || this.publishing.has(fingerprint)) {
      return;
    }

    this.publishing.add(fingerprint);

    try {
      await this.processFix(target, incident);
    } finally {
      this.publishing.delete(fingerprint);
    }
  }

  /**
   * Check, push and open the pull request of one committed fix
   *
   * @param {ITarget} target A target with `fix.pullRequest`
   * @param {ICommittedIncident} incident
   *
   * @returns {Promise<void>}
   */
  private async processFix(target: ITarget, incident: ICommittedIncident): Promise<void> {
    const { branch } = incident.fix;

    if (!branch || !(await this.worktreeService.hasBranch(target, branch))) {
      await this.handOff(target, incident, 'the branch of the fix is gone from the repository: nothing to push');

      return;
    }

    let pullRequest: IPullRequest;

    try {
      const { diff, files } = await this.worktreeService.diffAgainstBase(target, branch);
      const findings = privacyFindingsOf(diff);

      if (findings.length > 0) {
        const more = findings.length > LISTED_FINDINGS ? ` and ${findings.length - LISTED_FINDINGS} more` : '';

        await this.handOff(
          target,
          incident,
          `lines the fix adds look like personal data or secrets, not pushed: ${findings.slice(0, LISTED_FINDINGS).join(', ')}${more}`
        );

        return;
      }

      await this.worktreeService.push(target, branch);
      pullRequest = await this.gitHubClient.createPullRequest(repositoryOf(await this.worktreeService.findOrigin(target)), {
        title: pullRequestTitle(await this.worktreeService.findSubject(target, branch)),
        head: branch,
        base: target.fix?.baseBranch ?? 'main',
        body: pullRequestBody(
          incident.fix.reason,
          files,
          { id: incident.ticketId, url: this.youTrackClient.linkOf(incident.ticketId) },
          incident.fix.fixedBy
        ),
        draft: target.fix?.pullRequest?.draft ?? false
      });
    } catch (error) {
      await this.failAttempt(target, incident, sanitize((error as Error).message));

      return;
    }

    await this.incidentsStore.updateFix(incident.fingerprint, {
      status: FixStatusEnum.PULL_REQUEST,
      pullRequest: { number: pullRequest.number, url: pullRequest.url }
    });
    await this.updateTicket(target, incident, pullRequest);
    await this.telegramNotifier.send(
      target.name,
      `Fix of ${incident.ticketId} is in pull request #${pullRequest.number}, waits for review\n${pullRequest.url}\n${this.youTrackClient.linkOf(incident.ticketId)}`
    );
    this.logger.log({
      message: 'Pull request opened',
      target: target.name,
      fingerprint: incident.fingerprint,
      pull_request: pullRequest.number
    });
  }

  /**
   * The ticket learns of the pull request and moves to Review; a failure is logged
   *
   * @param {ITarget} target
   * @param {ICommittedIncident} incident
   * @param {IPullRequest} pullRequest
   *
   * @returns {Promise<void>}
   */
  private async updateTicket(target: ITarget, incident: ICommittedIncident, pullRequest: IPullRequest): Promise<void> {
    const { project, stage } = target.youTrack;

    try {
      await this.youTrackClient.createComment(
        incident.ticketId,
        `Pull request #${pullRequest.number} of the branch \`${incident.fix.branch ?? ''}\` waits for review: ${pullRequest.url}`
      );
      await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, stage.review);
    } catch (error) {
      this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
    }
  }

  /**
   * Count a failed attempt; the last one hands the fix to the owner
   *
   * @param {ITarget} target
   * @param {ICommittedIncident} incident
   * @param {string} reason Masked
   *
   * @returns {Promise<void>}
   */
  private async failAttempt(target: ITarget, incident: ICommittedIncident, reason: string): Promise<void> {
    const publishAttempts = (incident.fix.publishAttempts ?? 0) + 1;

    this.logger.warn({
      message: 'Publishing a fix failed',
      target: target.name,
      fingerprint: incident.fingerprint,
      publish_attempts: publishAttempts,
      error_message: reason
    });
    await this.incidentsStore.updateFix(incident.fingerprint, { publishAttempts });

    if (publishAttempts >= MAX_PUBLISH_ATTEMPTS) {
      await this.handOff(target, incident, `the push or the pull request failed ${publishAttempts} times: ${reason}`);
    }
  }

  /**
   * The fix waits for the owner
   *
   * @param {ITarget} target
   * @param {ICommittedIncident} incident
   * @param {string} reason Masked
   *
   * @returns {Promise<void>}
   */
  private async handOff(target: ITarget, incident: ICommittedIncident, reason: string): Promise<void> {
    await this.incidentsStore.updateFix(incident.fingerprint, { status: FixStatusEnum.NEEDS_OWNER, reason });
    await this.ownerHandoffService.askOwner(target, incident, reason);
    this.logger.log({
      message: 'Fix not published',
      target: target.name,
      fingerprint: incident.fingerprint,
      status: FixStatusEnum.NEEDS_OWNER
    });
  }

  /**
   * Whether an incident has a ticket and a committed fix
   *
   * @param {IIncident | undefined} incident
   *
   * @returns {boolean}
   */
  private isCommitted(incident: IIncident | undefined): incident is ICommittedIncident {
    return Boolean(incident?.ticketId) && incident?.fix?.status === FixStatusEnum.COMMITTED;
  }
}
