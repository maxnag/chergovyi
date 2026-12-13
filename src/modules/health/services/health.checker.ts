import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import type { IHealthResult } from '../interfaces/health-result.interface.js';

/**
 * Asks the health endpoint of a target
 */
@Injectable()
export class HealthChecker {
  /**
   * @param {DiscoverService} discoverService
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly discoverService: DiscoverService,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * One check: a success status within `HTTP_TIMEOUT_MS`. A failed check forgets the found address, so the next one
   * asks for it again — the target may have moved to another port
   *
   * @param {ITarget} target
   *
   * @returns {Promise<IHealthResult>}
   */
  async check(target: ITarget): Promise<IHealthResult> {
    let baseURL: string;

    try {
      baseURL = await this.discoverService.resolve(target.health.address, target.repositoryPath);
    } catch (error) {
      return { ok: false, problem: `address not found: ${(error as Error).message}` };
    }

    try {
      const response = await fetch(`${baseURL}${target.health.path}`, {
        signal: AbortSignal.timeout(this.configService.get('HTTP_TIMEOUT_MS', { infer: true }))
      });

      if (response.ok) {
        return { ok: true };
      }

      this.discoverService.forget(target.health.address, target.repositoryPath);

      return { ok: false, problem: `${target.health.path} answered ${response.status}` };
    } catch (error) {
      this.discoverService.forget(target.health.address, target.repositoryPath);

      return { ok: false, problem: `${target.health.path} did not answer: ${(error as Error).message}` };
    }
  }
}
