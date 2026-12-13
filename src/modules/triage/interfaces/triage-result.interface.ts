import type { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import type { VerdictEnum } from '../../incidents/enums/verdict.enum.js';

/**
 * What sorting decided about an incident, checked by the watcher
 */
export interface ITriageResult {
  /**
   * The verdict
   *
   * @var {VerdictEnum}
   */
  readonly verdict: VerdictEnum;

  /**
   * Why, masked, with the place in the code when it is known
   *
   * @var {string}
   */
  readonly reason: string;

  /**
   * Title of the ticket, masked, one line
   *
   * @var {string}
   */
  readonly summary: string;

  /**
   * Sections of the ticket the agent wrote, masked and made inert
   *
   * @var {Readonly<{ whatHappens: string, where: string, why: string, fixIdea: string }>}
   */
  readonly description: Readonly<{ whatHappens: string; where: string; why: string; fixIdea: string }>;

  /**
   * File and line of the cause, when the file exists inside the repository
   *
   * @var {string | undefined}
   */
  readonly place?: string;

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
   * Runner that sorted it
   *
   * @var {AgentRunnerNameEnum}
   */
  readonly runner: AgentRunnerNameEnum;

  /**
   * Full id of the model that answered, when the runner reports it
   *
   * @var {string | undefined}
   */
  readonly model?: string;
}
