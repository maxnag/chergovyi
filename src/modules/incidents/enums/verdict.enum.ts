/**
 * What sorting decided about an error
 */
export enum VerdictEnum {
  /** A defect in the code of the target: a ticket */
  CODE_BUG = 'code_bug',
  /** Caused outside the code (a site, a network, an API, the machine): no ticket */
  EXTERNAL = 'external',
  /** Normal behaviour logged as an error: no ticket */
  EXPECTED = 'expected',
  /** The agent could not tell: a ticket for the owner */
  UNKNOWN = 'unknown'
}
