/**
 * Where an incident comes from
 */
export enum IncidentKindEnum {
  /** An error line of the target in Loki */
  LOG = 'log',
  /** The health check of the target failed several times in a row */
  TARGET_DOWN = 'target_down',
  /** One part of the target does not work: its database, its web, its Grafana */
  PART_DOWN = 'part_down',
  /** Loki of the target cannot be read: the watcher is blind */
  LOKI_UNREACHABLE = 'loki_unreachable'
}
