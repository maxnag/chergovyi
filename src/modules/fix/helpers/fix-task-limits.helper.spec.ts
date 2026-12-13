import { createMock } from '@golevelup/ts-vitest';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { fixTaskLimits } from './fix-task-limits.helper.js';

describe('fixTaskLimits', () => {
  it('should take the limits of the plan and the fix from FIX_*, not from the settings of sorting', () => {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({
        FIX_MAX_TURNS: 60,
        FIX_MAX_BUDGET_USD: 2,
        FIX_TIMEOUT_MS: 1_200_000,
        AGENT_MAX_TURNS: 30,
        AGENT_MAX_BUDGET_USD: 0.5,
        AGENT_TIMEOUT_MS: 600_000
      })
    );

    expect(fixTaskLimits(configService)).toEqual({ maxTurns: 60, maxBudgetUSD: 2, timeoutMs: 1_200_000 });
  });
});
