/**
 * An error line of a target, read from Loki
 */
export interface ILogEntry {
  /**
   * Nanoseconds since the epoch, as Loki gives them
   *
   * @var {bigint}
   */
  readonly timestampNs: bigint;

  /**
   * The same moment in milliseconds since the epoch
   *
   * @var {number}
   */
  readonly timestampMs: number;

  /**
   * Key that tells this line from any other: the time and a hash of the stream and the text
   *
   * @var {string}
   */
  readonly key: string;

  /**
   * Process of the target (`service_name`)
   *
   * @var {string}
   */
  readonly service: string;

  /**
   * Level (`severity_text`)
   *
   * @var {string}
   */
  readonly severity: string;

  /**
   * Class or module that wrote the line
   *
   * @var {string | undefined}
   */
  readonly context?: string;

  /**
   * Request id of the chain
   *
   * @var {string | undefined}
   */
  readonly requestId?: string;

  /**
   * Text of the line
   *
   * @var {string}
   */
  readonly message: string;

  /**
   * Type of the error
   *
   * @var {string | undefined}
   */
  readonly exceptionType?: string;

  /**
   * Stack of the error
   *
   * @var {string | undefined}
   */
  readonly stack?: string;

  /**
   * Version of the build that wrote the line (`service_version`)
   *
   * @var {string | undefined}
   */
  readonly version?: string;
}
