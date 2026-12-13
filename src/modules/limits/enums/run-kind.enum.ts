/**
 * A kind of run of the agent with a limit of its own
 */
export enum RunKindEnum {
  /** Sorting of an incident, limited per hour */
  TRIAGE = 'triage',
  /** A fix of an incident, limited per day */
  FIX = 'fix'
}
