import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { readJSONFile, writeJSONFile } from '../../../common/helpers/json-file.helper.js';
import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { FixStatusEnum } from '../enums/fix-status.enum.js';
import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import { fingerprint } from '../helpers/fingerprint.helper.js';
import { isFixReturn } from '../helpers/fix-return.helper.js';
import { sanitize } from '../helpers/sanitize.helper.js';
import type { IObservation } from '../interfaces/observation.interface.js';
import type { IRecordedIncident } from '../interfaces/recorded-incident.interface.js';
import { type IIncident, incidentSchema } from '../schemas/incident.schema.js';

/**
 * Request ids kept per incident, newest last
 *
 * @type {number}
 */
const REQUEST_IDS_KEPT = 5;

/**
 * The journal file
 */
const journalSchema = z.object({ incidents: z.array(incidentSchema) });

/**
 * The journal of incidents in `state/incidents.json`: one entry per fingerprint, written after every change
 */
@Injectable()
export class IncidentsStore {
  /**
   * Incidents by fingerprint, loading or loaded: one load shared by every call, so two calls before the first load
   * never make two journals
   *
   * @var {Promise<Map<string, IIncident>> | undefined}
   */
  private incidents: Promise<Map<string, IIncident>> | undefined;

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Every incident
   *
   * @returns {Promise<IIncident[]>}
   */
  async findAll(): Promise<IIncident[]> {
    return [...(await this.load()).values()];
  }

  /**
   * The incident of a fingerprint
   *
   * @param {string} key Fingerprint
   *
   * @returns {Promise<IIncident | undefined>}
   */
  async findOne(key: string): Promise<IIncident | undefined> {
    return (await this.load()).get(key);
  }

  /**
   * Add an occurrence: a new fingerprint opens an incident, a known one counts it. An incident resolved before opens
   * again; a verified fix whose error came back becomes `returned`
   *
   * @param {IObservation} observation
   *
   * @returns {Promise<IRecordedIncident>}
   */
  async create(observation: IObservation): Promise<IRecordedIncident> {
    const incidents = await this.load();
    const key = fingerprint(observation);
    const seenAt = observation.seenAt.toISOString();
    const known = incidents.get(key);
    const requestIds = observation.requestId ? [observation.requestId] : [];
    const returned = isFixReturn(known?.fix, observation.version, seenAt);
    const isLatest = !known || seenAt >= known.lastSeenAt;

    const incident: IIncident = known
      ? {
          ...known,
          count: known.count + 1,
          lastSeenAt: isLatest ? seenAt : known.lastSeenAt,
          lastVersion: isLatest ? (observation.version ?? known.lastVersion) : known.lastVersion,
          requestIds: [...new Set([...known.requestIds, ...requestIds])].slice(-REQUEST_IDS_KEPT),
          sample: known.kind === IncidentKindEnum.LOG ? known.sample : sanitize(observation.message),
          fix:
            returned && known.fix
              ? { ...known.fix, status: FixStatusEnum.RETURNED, returnedAt: seenAt, returnedVersion: observation.version }
              : known.fix,
          resolvedAt: undefined
        }
      : {
          fingerprint: key,
          targetName: observation.targetName,
          kind: observation.kind,
          service: observation.service,
          context: observation.context,
          exceptionType: observation.exceptionType,
          sample: sanitize(observation.message),
          stack: observation.stack ? sanitize(observation.stack) : undefined,
          requestIds,
          count: 1,
          firstSeenAt: seenAt,
          lastSeenAt: seenAt,
          lastVersion: observation.version,
          triageAttempts: 0
        };

    incidents.set(key, incident);
    await this.save();

    return { incident, isNew: !known, reopened: Boolean(known?.resolvedAt), returned };
  }

  /**
   * Change fields of an incident
   *
   * @param {string} key Fingerprint
   * @param {Partial<IIncident>} changes
   *
   * @throws {Error} When no incident has the fingerprint
   *
   * @returns {Promise<IIncident>}
   */
  async update(key: string, changes: Partial<IIncident>): Promise<IIncident> {
    const incidents = await this.load();
    const current = incidents.get(key);

    if (!current) {
      throw new Error(`No incident ${key}`);
    }

    const incident = { ...current, ...changes, fingerprint: key };

    incidents.set(key, incident);
    await this.save();

    return incident;
  }

  /**
   * Change fields of the fix of an incident; an incident without a fix gets a `planned` one started now
   *
   * @param {string} key Fingerprint
   * @param {Partial<NonNullable<IIncident['fix']>>} changes
   *
   * @throws {Error} When no incident has the fingerprint
   *
   * @returns {Promise<IIncident>}
   */
  async updateFix(key: string, changes: Partial<NonNullable<IIncident['fix']>>): Promise<IIncident> {
    const current = (await this.load()).get(key)?.fix;
    const base = current ?? { status: FixStatusEnum.PLANNED, attempts: 0, startedAt: new Date().toISOString() };

    return this.update(key, { fix: { ...base, ...changes } });
  }

  /**
   * Journal from the state folder, read once
   *
   * @returns {Promise<Map<string, IIncident>>}
   */
  private async load(): Promise<Map<string, IIncident>> {
    if (!this.incidents) {
      this.incidents = readJSONFile(this.path(), journalSchema, { incidents: [] }).then(
        journal => new Map(journal.incidents.map(incident => [incident.fingerprint, incident]))
      );
      this.incidents.catch(() => {
        this.incidents = undefined;
      });
    }

    return this.incidents;
  }

  /**
   * Write the journal
   *
   * @returns {Promise<void>}
   */
  private async save(): Promise<void> {
    await writeJSONFile(this.path(), { incidents: [...(await this.load()).values()] });
  }

  /**
   * Path of the journal
   *
   * @returns {string}
   */
  private path(): string {
    return join(resolveSettingPath(this.configService.get('CHERGOVYI_STATE_DIR', { infer: true })), 'incidents.json');
  }
}
