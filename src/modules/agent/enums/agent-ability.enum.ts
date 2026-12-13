/**
 * What a task lets the agent do, by meaning; each runner turns an ability into its own tools
 */
export enum AgentAbilityEnum {
  /** Read the files of the target's repository, nothing outside it */
  READ_REPOSITORY = 'read_repository',

  /** Read the history of the target's repository: log, show, blame */
  READ_GIT_HISTORY = 'read_git_history',

  /** Query the target's logs */
  READ_LOGS = 'read_logs',

  /** Change files of the working folder of the task, only those its `editablePaths` name */
  EDIT_WORKTREE = 'edit_worktree'
}
