import type { IncidentKindEnum } from '../enums/incident-kind.enum.js';

/**
 * One occurrence of a problem of a target, before it joins an incident
 */
export interface IObservation {
  /**
   * Name of the target
   *
   * @var {string}
   */
  readonly targetName: string;

  /**
   * Where it comes from
   *
   * @var {IncidentKindEnum}
   */
  readonly kind: IncidentKindEnum;

  /**
   * Process of the target
   *
   * @var {string}
   */
  readonly service: string;

  /**
   * Class or module that wrote the line
   *
   * @var {string | undefined}
   */
  readonly context?: string;

  /**
   * Type of the error
   *
   * @var {string | undefined}
   */
  readonly exceptionType?: string;

  /**
   * Text of the problem
   *
   * @var {string}
   */
  readonly message: string;

  /**
   * Stack of the error
   *
   * @var {string | undefined}
   */
  readonly stack?: string;

  /**
   * Request id of the chain
   *
   * @var {string | undefined}
   */
  readonly requestId?: string;

  /**
   * Version of the build that wrote it
   *
   * @var {string | undefined}
   */
  readonly version?: string;

  /**
   * When it happened
   *
   * @var {Date}
   */
  readonly seenAt: Date;
}
