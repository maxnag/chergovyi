import type { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';

/**
 * One run of the fix agent, checked by the watcher
 */
export interface IFixRunResult {
  /**
   * Subject of the commit, one masked line
   *
   * @var {string | undefined}
   */
  readonly commitSubject?: string;

  /**
   * Points of the body of the commit, masked
   *
   * @var {readonly string[]}
   */
  readonly commitBody: readonly string[];

  /**
   * What the agent changed, masked and inert
   *
   * @var {string}
   */
  readonly summary: string;

  /**
   * What went wrong when the run gave no valid answer
   *
   * @var {string | undefined}
   */
  readonly problem?: string;

  /**
   * Whether the run was stopped by the watcher shutting down
   *
   * @var {boolean}
   */
  readonly aborted: boolean;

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
   * Runner that made the fix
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
