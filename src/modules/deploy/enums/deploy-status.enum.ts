/**
 * Where the deployment of a target stands
 */
export enum DeployStatusEnum {
  /** Stop, switch to the tag, install, start, and the first health check are running */
  DEPLOYING = 'deploying',
  /** The release passed health and is in its start phase: a failing health rolls it back */
  STARTING = 'starting',
  /** The start phase passed */
  LIVE = 'live',
  /** The folder left the deployed release in the start phase, not by the watcher: no rollback */
  SUPERSEDED = 'superseded',
  /** The rollback to the previous version is running */
  ROLLING_BACK = 'rolling_back',
  /** The release was rolled back and the previous version passed health */
  ROLLED_BACK = 'rolled_back',
  /** The rollback did not help either: the target does not answer */
  FAILED = 'failed'
}
