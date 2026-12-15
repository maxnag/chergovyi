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
  /** The fix could not run: git, the installation or the agent failed */
  FAILED = 'failed',
  /** The watcher shut down during the fix */
  INTERRUPTED = 'interrupted',
  /** The fix is committed on its branch: it waits for the owner, or for its pull request when the target publishes */
  COMMITTED = 'committed',
  /** The branch is pushed and its pull request is open */
  PULL_REQUEST = 'pull_request',
  /** The pull request is merged */
  MERGED = 'merged',
  /** The pull request is closed without a merge */
  CLOSED = 'closed'
}
