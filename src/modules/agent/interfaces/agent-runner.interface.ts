import type { AgentRunnerNameEnum } from '../enums/agent-runner-name.enum.js';
import type { IAgentRunResult } from './agent-run-result.interface.js';
import type { IAgentTask } from './agent-task.interface.js';

/**
 * Something that runs agent tasks. Every runner keeps these rules, whatever model is behind it:
 *
 * - the agent gets the abilities of the task and the tools the target opened, nothing more;
 * - a read ability gives no tool that writes or reaches another system: the agent reads untrusted log text, so
 *   tickets, comments and messages are made by the watcher from the checked answer;
 * - only `EDIT_WORKTREE` writes, and only files inside `cwd` that match the task's `editablePaths`; no ability runs
 *   a program, reaches the network or another system;
 * - the run keeps the limits of the task: turns, budget and time;
 * - the answer is checked by the schema of the task before it is returned; an answer that fails is a `problem`;
 * - the run signs in one way only and gets a short list of machine variables, never the tokens of the watcher;
 * - a run keeps no memory and no session: it starts from nothing, and what outlives it is written by the watcher
 */
export interface IAgentRunner {
  /**
   * Name the settings choose it by
   *
   * @var {AgentRunnerNameEnum}
   */
  readonly name: AgentRunnerNameEnum;

  /**
   * One run of a task
   *
   * @param {IAgentTask<T>} task
   *
   * @throws {Error} When the runner cannot start at all
   *
   * @returns {Promise<IAgentRunResult<T>>}
   */
  run<T>(task: IAgentTask<T>): Promise<IAgentRunResult<T>>;

  /**
   * What stops the runner from working: no way to sign in, no program
   *
   * @returns {Promise<string[]>} Problems, empty when it can work
   */
  validate(): Promise<string[]>;
}
