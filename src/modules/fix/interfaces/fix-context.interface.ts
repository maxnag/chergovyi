import type { IIncident } from '../../incidents/schemas/incident.schema.js';
import type { IFixSettings } from '../../targets/schemas/fix-settings.schema.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import type { IWorktree } from './worktree.interface.js';

/**
 * What every step of one fix knows
 */
export interface IFixContext {
  /**
   * The target
   *
   * @var {ITarget}
   */
  readonly target: ITarget;

  /**
   * Its fix settings
   *
   * @var {IFixSettings}
   */
  readonly settings: IFixSettings;

  /**
   * The incident with its ticket
   *
   * @var {IIncident & { ticketId: string }}
   */
  readonly incident: IIncident & { readonly ticketId: string };

  /**
   * The worktree of the fix
   *
   * @var {IWorktree}
   */
  readonly worktree: IWorktree;

  /**
   * Conventions of the project for the prompts, safe inside a fenced block
   *
   * @var {string}
   */
  readonly conventions: string;

  /**
   * Stops the fix when the watcher shuts down
   *
   * @var {AbortSignal}
   */
  readonly signal: AbortSignal;
}
