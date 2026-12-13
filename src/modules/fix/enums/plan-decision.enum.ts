/**
 * What the plan of a fix decided
 */
export enum PlanDecisionEnum {
  /** The defect can be fixed inside the editable paths, with a test */
  FIX = 'fix',
  /** The fix needs the owner: a migration, a dependency, a configuration, a design choice */
  NEEDS_OWNER = 'needs_owner',
  /** The base branch already has no such defect */
  ALREADY_FIXED = 'already_fixed'
}
