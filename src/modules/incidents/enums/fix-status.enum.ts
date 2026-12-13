/**
 * Where the fix of an incident stands
 */
export enum FixStatusEnum {
  /** A worktree is made and the plan is being written or followed */
  PLANNED = 'planned',
  /** The fix stopped and waits for the owner: a plan outside the editable paths, failed checks, a refused diff */
  NEEDS_OWNER = 'needs_owner',
  /** The plan found the defect already fixed on the base branch */
  ALREADY_FIXED = 'already_fixed',
  /** The fix could not run: git, the install or the agent failed */
  FAILED = 'failed',
  /** The watcher shut down during the fix */
  INTERRUPTED = 'interrupted',
  /** The fix is committed on its branch and waits for the owner */
  COMMITTED = 'committed'
}
