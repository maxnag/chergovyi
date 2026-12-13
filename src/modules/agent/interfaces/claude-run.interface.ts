/**
 * One run of Claude Code in print mode
 */
export interface IClaudeRunRequest {
  /**
   * The task
   *
   * @var {string}
   */
  readonly prompt: string;

  /**
   * Working folder: the repository of the target
   *
   * @var {string}
   */
  readonly cwd: string;

  /**
   * Model id
   *
   * @var {string}
   */
  readonly model: string;

  /**
   * Tools that run without asking; every other call is refused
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

  /**
   * MCP configuration files besides the one of the agent, absolute
   *
   * @var {readonly string[]}
   */
  readonly extraMCPConfigs: readonly string[];

  /**
   * JSON Schema of the answer
   *
   * @var {Readonly<Record<string, unknown>>}
   */
  readonly jsonSchema: Readonly<Record<string, unknown>>;

  /**
   * Address of Loki for its MCP server
   *
   * @var {string}
   */
  readonly lokiURL: string;
}

/**
 * Outcome of a run
 */
export interface IClaudeRunResult {
  /**
   * The answer of the schema, when the run produced one
   *
   * @var {unknown}
   */
  readonly structuredOutput?: unknown;

  /**
   * What went wrong, when the run gave no answer
   *
   * @var {string | undefined}
   */
  readonly problem?: string;

  /**
   * Cost reported by Claude Code, in US dollars
   *
   * @var {number | undefined}
   */
  readonly costUSD?: number;

  /**
   * Duration of the run
   *
   * @var {number}
   */
  readonly durationMs: number;
}
