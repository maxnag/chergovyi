/**
 * Whether a fix of a target must bring a regression test
 */
export enum RegressionTestEnum {
  /** Every fix changes or adds a spec that fails without it and passes with it */
  REQUIRED = 'required',

  /** A spec when one fits the spec paths; otherwise the checks of the target decide alone */
  OPTIONAL = 'optional'
}
