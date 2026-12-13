import { readFile } from 'node:fs/promises';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { resolveSettingPath } from '../../../common/helpers/path.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import type { ITarget } from '../schemas/target.schema.js';
import { targetsFileSchema } from '../schemas/targets-file.schema.js';

/**
 * The projects the watcher looks after, read once from the targets file
 */
@Injectable()
export class TargetsService {
  /**
   * Targets with absolute paths, once loaded
   *
   * @var {ReadonlyArray<ITarget> | undefined}
   */
  private targets: readonly ITarget[] | undefined;

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Every target; the file is read on the first call
   *
   * @throws {Error} When the file is missing or does not match the schema
   *
   * @returns {Promise<readonly ITarget[]>}
   */
  async findAll(): Promise<readonly ITarget[]> {
    if (this.targets) {
      return this.targets;
    }

    const path = resolveSettingPath(this.configService.get('CHERGOVYI_TARGETS_FILE', { infer: true }));
    const file = targetsFileSchema.parse(JSON.parse(await readFile(path, 'utf8')));

    this.targets = file.targets.map(target => ({
      ...target,
      repositoryPath: resolveSettingPath(target.repositoryPath),
      logFiles: target.logFiles.map(logFile => resolveSettingPath(logFile)),
      fix: target.fix && { ...target.fix, conventionFiles: target.fix.conventionFiles.map(path => resolveSettingPath(path)) }
    }));

    return this.targets;
  }
}
