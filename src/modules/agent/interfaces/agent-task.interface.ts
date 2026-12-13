import type { z } from 'zod';

import type { AgentAbilityEnum } from '../enums/agent-ability.enum.js';
import type { AgentTaskEnum } from '../enums/agent-task.enum.js';

/**
 * Tools of the target's own MCP servers, as its settings open them; they add to the abilities of a task
 */
export interface IAgentTargetTools {
  /**
   * MCP configuration files of the target, absolute
   *
   * @var {readonly string[]}
   */
  readonly mcpConfigs: readonly string[];

  /**
   * Tools of those servers the agent may call
   *
   * @var {readonly string[]}
   */
  readonly allowedTools: readonly string[];

  /**
   * Tools taken away altogether
   *
   * @var {readonly string[]}
   */
  readonly disallowedTools: readonly string[];
}

/**
 * Limits of one run of a task
 */
export interface IAgentTaskLimits {
  /**
   * Turns of the model before the run stops
   *
   * @var {number}
   */
  readonly maxTurns: number;

  /**
   * Spending before the run stops, in US dollars
   *
   * @var {number}
   */
  readonly maxBudgetUSD: number;

  /**
   * Milliseconds before the run is killed
   *
   * @var {number}
   */
  readonly timeoutMs: number;
}

/**
 * What a task needs, without a word about who does it
 *
 * @template T Type of the answer
 */
export interface IAgentTask<T> {
  /**
   * Which task it is: it chooses the runner
   *
   * @var {AgentTaskEnum}
   */
  readonly task: AgentTaskEnum;

  /**
   * The instructions
   *
   * @var {string}
   */
  readonly prompt: string;

  /**
   * Working folder: the repository of the target, or the worktree of a fix
   *
   * @var {string}
   */
  readonly cwd: string;

  /**
   * Limits of the run
   *
   * @var {IAgentTaskLimits}
   */
  readonly limits: IAgentTaskLimits;

  /**
   * Glob patterns of the files `EDIT_WORKTREE` may change, relative to `cwd`; without them nothing is written
   *
   * @var {ReadonlyArray<string> | undefined}
   */
  readonly editablePaths?: readonly string[];

  /**
   * What the agent may do; nothing else is granted
   *
   * @var {readonly AgentAbilityEnum[]}
   */
  readonly abilities: readonly AgentAbilityEnum[];

  /**
   * Schema the answer must pass
   *
   * @var {z.ZodType<T>}
   */
  readonly answerSchema: z.ZodType<T>;

  /**
   * Model: an alias follows the newest version, a full id pins one
   *
   * @var {string}
   */
  readonly model: string;

  /**
   * MCP servers of the target it opened to the agent
   *
   * @var {IAgentTargetTools}
   */
  readonly targetTools: IAgentTargetTools;

  /**
   * Address of the target's logs; only `READ_LOGS` needs it
   *
   * @var {string | undefined}
   */
  readonly logsURL?: string;

  /**
   * Stops the run when aborted: the watcher is shutting down
   *
   * @var {AbortSignal | undefined}
   */
  readonly signal?: AbortSignal;
}
