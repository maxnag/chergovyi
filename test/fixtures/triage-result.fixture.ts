import { AgentRunnerNameEnum } from '../../src/modules/agent/enums/agent-runner-name.enum.js';
import { VerdictEnum } from '../../src/modules/incidents/enums/verdict.enum.js';
import type { ITriageResult } from '../../src/modules/triage/interfaces/triage-result.interface.js';

/**
 * A checked answer of the sorting agent about a fictional target
 *
 * @param {Partial<ITriageResult>} changes
 *
 * @returns {ITriageResult}
 */
export function triageResultFixture(changes: Partial<ITriageResult> = {}): ITriageResult {
  return {
    verdict: VerdictEnum.CODE_BUG,
    reason: 'The order has no total when the cart is empty',
    summary: 'Payment fails for an empty cart',
    description: {
      whatHappens: 'Paying for an empty cart throws.',
      where: '`OrderService.pay` reads `cart.total`.',
      why: 'An empty cart has no `total`.',
      fixIdea: 'Refuse to pay for an empty cart.'
    },
    place: 'src/order.service.ts:10',
    suspiciousInput: false,
    runner: AgentRunnerNameEnum.CLAUDE_CODE,
    model: 'claude-haiku-5-5',
    ...changes
  };
}
