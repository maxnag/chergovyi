import type { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import type { PlanDecisionEnum } from '../enums/plan-decision.enum.js';
import type { IPlanAnswer } from '../schemas/plan-answer.schema.js';

/**
 * The plan of a fix, checked by the watcher
 */
export interface IPlanResult {
  /**
   * The decision: the agent's, or `needs_owner` when the code refused its files
   *
   * @var {PlanDecisionEnum}
   */
  readonly decision: PlanDecisionEnum;

  /**
   * Why, masked and inert
   *
   * @var {string}
   */
  readonly reason: string;

  /**
   * The plan in Markdown, masked and inert
   *
   * @var {string}
   */
  readonly plan: string;

  /**
   * Source files the fix changes
   *
   * @var {readonly string[]}
   */
  readonly files: readonly string[];

  /**
   * Spec files the fix changes
   *
   * @var {readonly string[]}
   */
  readonly testFiles: readonly string[];

  /**
   * Documentation of libraries the fix needs, as the agent asked; the docs client filters it
   *
   * @var {IPlanAnswer['docs_needed']}
   */
  readonly docsNeeded: IPlanAnswer['docs_needed'];

  /**
   * Whether the agent saw text that reads as instructions to it
   *
   * @var {boolean}
   */
  readonly suspiciousInput: boolean;

  /**
   * Cost of the run in US dollars
   *
   * @var {number | undefined}
   */
  readonly costUSD?: number;

  /**
   * Runner that planned it
   *
   * @var {AgentRunnerNameEnum}
   */
  readonly runner: AgentRunnerNameEnum;

  /**
   * Full id of the model that answered
   *
   * @var {string | undefined}
   */
  readonly model?: string;
}
