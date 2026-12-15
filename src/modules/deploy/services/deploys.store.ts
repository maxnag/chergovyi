import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { readJSONFile, writeJSONFile } from '../../../common/helpers/json-file.helper.js';
import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { type IDeployRecord, deployRecordSchema } from '../schemas/deploy-record.schema.js';

/**
 * The journal file
 */
const journalSchema = z.object({ deploys: z.array(deployRecordSchema) });

/**
 * The journal of deployments in `state/deploys.json`: one record per target. It is read from the file on every call,
 * since `pnpm deploy:resume` changes it from another process
 */
@Injectable()
export class DeploysStore {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * The record of a target
   *
   * @param {string} targetName
   *
   * @returns {Promise<IDeployRecord | undefined>}
   */
  async findOne(targetName: string): Promise<IDeployRecord | undefined> {
    return (await this.read()).find(record => record.targetName === targetName);
  }

  /**
   * Write the record of a target in place of the one before
   *
   * @param {IDeployRecord} record
   *
   * @returns {Promise<IDeployRecord>}
   */
  async save(record: IDeployRecord): Promise<IDeployRecord> {
    const others = (await this.read()).filter(candidate => candidate.targetName !== record.targetName);

    await writeJSONFile(this.path(), { deploys: [...others, record] });

    return record;
  }

  /**
   * Change fields of the record of a target
   *
   * @param {string} targetName
   * @param {Partial<IDeployRecord>} changes
   *
   * @throws {Error} When the target has no record
   *
   * @returns {Promise<IDeployRecord>}
   */
  async update(targetName: string, changes: Partial<IDeployRecord>): Promise<IDeployRecord> {
    const current = await this.findOne(targetName);

    if (!current) {
      throw new Error(`No deployment of ${targetName}`);
    }

    return this.save({ ...current, ...changes, targetName });
  }

  /**
   * Every record
   *
   * @returns {Promise<IDeployRecord[]>}
   */
  private async read(): Promise<IDeployRecord[]> {
    return (await readJSONFile(this.path(), journalSchema, { deploys: [] })).deploys;
  }

  /**
   * Path of the journal
   *
   * @returns {string}
   */
  private path(): string {
    return join(resolveSettingPath(this.configService.get('CHERGOVYI_STATE_DIR', { infer: true })), 'deploys.json');
  }
}
