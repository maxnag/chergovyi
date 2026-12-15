import { Injectable, Logger } from '@nestjs/common';

import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';

/**
 * Characters of a reason quoted in a message
 *
 * @type {number}
 */
const QUOTED_REASON = 300;

/**
 * Hands a fix to the owner: a comment, the stage Review, the tag needs-owner, a message. A failed change of the
 * ticket is logged, the message is sent anyway
 */
@Injectable()
export class OwnerHandoffService {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(OwnerHandoffService.name);

  /**
   * @param {YouTrackClient} youTrackClient
   * @param {TelegramNotifier} telegramNotifier
   */
  constructor(
    private readonly youTrackClient: YouTrackClient,
    private readonly telegramNotifier: TelegramNotifier
  ) {}

  /**
   * Hand a fix to the owner
   *
   * @param {ITarget} target
   * @param {IIncident & { ticketId: string }} incident
   * @param {string} reason Masked
   *
   * @returns {Promise<void>}
   */
  async askOwner(target: ITarget, incident: IIncident & { readonly ticketId: string }, reason: string): Promise<void> {
    const { project, stage, tags } = target.youTrack;

    try {
      await this.youTrackClient.createComment(incident.ticketId, `The fix waits for the owner: ${reason}`);
      await this.youTrackClient.updateStage(project, incident.ticketId, stage.field, stage.review);

      if (tags.needsOwner) {
        await this.youTrackClient.addTag(incident.ticketId, tags.needsOwner);
      }
    } catch (error) {
      this.logger.warn({ message: 'Ticket update failed', ticket_id: incident.ticketId, error_message: (error as Error).message });
    }

    await this.telegramNotifier.send(
      target.name,
      `Fix of ${incident.ticketId} waits for the owner: ${reason.slice(0, QUOTED_REASON)}\n${this.youTrackClient.linkOf(incident.ticketId)}`
    );
  }
}
