import type { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import type { IAgentTaskLimits } from '../../agent/interfaces/agent-task.interface.js';

/**
 * Limits of one run of the plan or the fix, from the settings
 *
 * @param {ConfigService<IEnv, true>} configService
 *
 * @returns {IAgentTaskLimits}
 */
export function fixTaskLimits(configService: ConfigService<IEnv, true>): IAgentTaskLimits {
  return {
    maxTurns: configService.get('FIX_MAX_TURNS', { infer: true }),
    maxBudgetUSD: configService.get('FIX_MAX_BUDGET_USD', { infer: true }),
    timeoutMs: configService.get('FIX_TIMEOUT_MS', { infer: true })
  };
}
