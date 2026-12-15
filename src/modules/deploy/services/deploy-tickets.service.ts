import { Injectable, Logger } from '@nestjs/common';

import { OwnerHandoffService } from '../../fix/services/owner-handoff.service.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import type { ITicketChange } from '../interfaces/ticket-change.interface.js';
import type { ITicketedIncident } from '../interfaces/ticketed-incident.interface.js';
import type { IDeployRecord } from '../schemas/deploy-record.schema.js';

/**
 * Characters of a reason quoted in a message
 *
 * @type {number}
 */
const QUOTED_REASON = 300;

/**
 * Tickets and messages of deployments: the stages Staging, Done and Develop, the tag rolled-back, comments. The texts
 * are made here from the journal; a stash is told in Telegram only, never in a ticket. A failed change of a ticket is
 * logged, the message is sent anyway
 */
@Injectable()
export class DeployTicketsService {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(DeployTicketsService.name);

  /**
   * @param {OwnerHandoffService} ownerHandoffService
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   */
  constructor(
    private readonly ownerHandoffService: OwnerHandoffService,
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier
  ) {}

  /**
   * A release is not deployed by itself: each fix it carries waits for the owner
   *
   * @param {ITarget} target
   * @param {readonly ITicketedIncident[]} incidents
   * @param {string} reason Masked; names the release and what in it waits for the owner
   *
   * @returns {Promise<void>}
   */
  async askOwner(target: ITarget, incidents: readonly ITicketedIncident[], reason: string): Promise<void> {
    for (const incident of incidents) {
      await this.ownerHandoffService.askOwner(target, incident, reason);
    }
  }

  /**
   * A release passed the gate after a refusal: the tickets of its fixes lose the tag needs-owner
   *
   * @param {ITarget} target
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async clearOwnerHold(target: ITarget, incidents: readonly ITicketedIncident[]): Promise<void> {
    const { needsOwner } = target.youTrack.tags;

    if (!needsOwner) {
      return;
    }

    for (const incident of incidents) {
      try {
        await this.youTrackClient.removeTag(incident.ticketId, needsOwner);
      } catch (error) {
        this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
      }
    }
  }

  /**
   * A release started and passed health: its tickets go to Staging
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async reportStarted(target: ITarget, record: IDeployRecord, incidents: readonly ITicketedIncident[]): Promise<void> {
    const was = record.previousVersion ? `v${record.previousVersion}` : 'no release';

    await this.updateTickets(target, incidents, {
      stage: target.youTrack.stage.staging,
      comment: `Deployed in ${record.tag}: the start phase checks it.`
    });
    await this.telegramNotifier.send(
      target.name,
      `Started on ${record.tag} (was ${was}): ${this.ticketsOf(incidents)}${this.stashNoteOf(record)}`
    );
  }

  /**
   * The start phase of a release passed: its tickets go to Done
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async reportLive(target: ITarget, record: IDeployRecord, incidents: readonly ITicketedIncident[]): Promise<void> {
    await this.updateTickets(target, incidents, {
      stage: target.youTrack.stage.done,
      comment: `${record.tag} passed its start phase. A return of the error in this version or a newer one opens the ticket again.`
    });
    await this.telegramNotifier.send(target.name, `${record.tag} works: ${this.ticketsOf(incidents)}`);
  }

  /**
   * The folder left a release in its start phase, not by the watcher: no rollback, its tickets go to Done
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async reportSuperseded(target: ITarget, record: IDeployRecord, incidents: readonly ITicketedIncident[]): Promise<void> {
    await this.updateTickets(target, incidents, {
      stage: target.youTrack.stage.done,
      comment: `Production left ${record.tag} for another version: no rollback. A return of the error opens the ticket again.`
    });
    await this.telegramNotifier.send(target.name, `Production left ${record.tag} for another version: rollback is off`);
  }

  /**
   * Production already runs a version not older than the release of the fixes: their tickets go to Done
   *
   * @param {ITarget} target
   * @param {string} releaseTag Release that carries the fixes
   * @param {string} runningTag Release in production
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {Promise<void>}
   */
  async reportAlreadyRunning(
    target: ITarget,
    releaseTag: string,
    runningTag: string,
    incidents: readonly ITicketedIncident[]
  ): Promise<void> {
    await this.updateTickets(target, incidents, {
      stage: target.youTrack.stage.done,
      comment: `Released in ${releaseTag}; production already runs ${runningTag}. A return of the error opens the ticket again.`
    });
    await this.telegramNotifier.send(target.name, `Production already runs ${runningTag}, which carries ${this.ticketsOf(incidents)}`);
  }

  /**
   * A release was rolled back: its tickets go to Develop with the tag rolled-back and the reason. When the rollback
   * did not help either the message says so loudly
   *
   * @param {ITarget} target
   * @param {IDeployRecord} record With the reason
   * @param {readonly ITicketedIncident[]} incidents
   * @param {boolean} recovered Whether the previous version passed health
   *
   * @returns {Promise<void>}
   */
  async reportRolledBack(
    target: ITarget,
    record: IDeployRecord,
    incidents: readonly ITicketedIncident[],
    recovered: boolean
  ): Promise<void> {
    const reason = (record.reason ?? 'unknown').slice(0, QUOTED_REASON);

    await this.updateTickets(target, incidents, {
      stage: target.youTrack.stage.develop,
      comment: `${record.tag} was rolled back to ${record.previousRef}: ${record.reason ?? 'unknown'}`,
      tagId: target.youTrack.tags.rolledBack
    });

    const text = recovered
      ? `${record.tag} is rolled back to ${record.previousRef}: ${reason}\nDeployments of the target wait for pnpm deploy:resume ${target.name}`
      : `PRODUCTION DOES NOT ANSWER, the rollback did not help: ${record.tag} → ${record.previousRef}: ${reason}\nDeployments of the target wait for pnpm deploy:resume ${target.name}`;

    await this.telegramNotifier.send(target.name, text);
  }

  /**
   * The error of a verified fix came back: its ticket goes to Develop, without a rollback
   *
   * @param {ITarget} target
   * @param {ITicketedIncident} incident Its fix is `returned`
   *
   * @returns {Promise<void>}
   */
  async reportReturn(target: ITarget, incident: ITicketedIncident): Promise<void> {
    const version = incident.fix?.returnedVersion ? `v${incident.fix.returnedVersion}` : 'a line without a version';

    await this.updateTickets(target, [incident], {
      stage: target.youTrack.stage.develop,
      comment: `The error came back in ${version}: the fix did not help.`
    });
    await this.telegramNotifier.send(
      target.name,
      `The error of ${incident.ticketId} came back in ${version}: the fix did not help\n${this.youTrackClient.linkOf(incident.ticketId)}`
    );
  }

  /**
   * Change each ticket; a failure is logged and the others go on
   *
   * @param {ITarget} target
   * @param {readonly ITicketedIncident[]} incidents
   * @param {ITicketChange} change
   *
   * @returns {Promise<void>}
   */
  private async updateTickets(target: ITarget, incidents: readonly ITicketedIncident[], change: ITicketChange): Promise<void> {
    const { project, stage } = target.youTrack;

    for (const incident of incidents) {
      try {
        await this.youTrackClient.createComment(incident.ticketId, change.comment);
        await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, change.stage);

        if (change.tagId) {
          await this.youTrackClient.addTag(incident.ticketId, change.tagId);
        }
      } catch (error) {
        this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
      }
    }
  }

  /**
   * Links of the tickets for a message
   *
   * @param {readonly ITicketedIncident[]} incidents
   *
   * @returns {string}
   */
  private ticketsOf(incidents: readonly ITicketedIncident[]): string {
    return incidents.map(incident => `${incident.ticketId} ${this.youTrackClient.linkOf(incident.ticketId)}`).join('\n');
  }

  /**
   * Words about the stash of a deployment for a message; nothing without one
   *
   * @param {IDeployRecord} record
   *
   * @returns {string}
   */
  private stashNoteOf(record: IDeployRecord): string {
    if (!record.stash) {
      return '';
    }

    const branch = record.stash.branch ? `; it stood on the branch ${record.stash.branch}` : '';

    return `\nChanges of the folder are in git stash "${record.stash.message}"${branch}`;
  }
}
