import { RegressionTestEnum } from '../../targets/enums/regression-test.enum.js';

/**
 * The rule of the regression test for a prompt, in words
 *
 * @param {RegressionTestEnum} regressionTest
 *
 * @returns {string}
 */
export function regressionTestRule(regressionTest: RegressionTestEnum): string {
  return regressionTest === RegressionTestEnum.REQUIRED
    ? 'Every fix brings a regression test in a spec file that matches the spec paths: it fails without the change and passes with it.'
    : 'Write a regression test only when a spec file that matches the spec paths fits the code: it fails without the change and passes with it. Never write an end-to-end spec or a spec outside the spec paths; when no such spec fits (the code needs a database or a running service), the fix brings no test and the checks of the project decide.';
}
