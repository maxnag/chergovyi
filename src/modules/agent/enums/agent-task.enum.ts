/**
 * A task an agent does; each one chooses its runner and model in the settings
 */
export enum AgentTaskEnum {
  /** Sort a new incident: what it is and where it comes from */
  TRIAGE = 'triage',

  /** Plan the fix of a defect: what to change, which test proves it, whether the owner must decide */
  PLAN = 'plan',

  /** Make the fix a plan describes, inside the worktree of the fix */
  FIX = 'fix'
}
