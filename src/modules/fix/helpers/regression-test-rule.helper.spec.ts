import { describe, expect, it } from 'vitest';

import type { RegressionTestEnum } from '../../targets/enums/regression-test.enum.js';
import { regressionTestRule } from './regression-test-rule.helper.js';

describe('regressionTestRule', () => {
  it('should demand a regression test when the target requires one', () => {
    expect(regressionTestRule('required' as RegressionTestEnum)).toMatch(/^Every fix brings a regression test/);
  });

  it('should allow a fix without a test and forbid an end-to-end spec when the test is optional', () => {
    const rule = regressionTestRule('optional' as RegressionTestEnum);

    expect(rule).toMatch(/^Write a regression test only when/);
    expect(rule).toContain('Never write an end-to-end spec');
    expect(rule).toContain('the fix brings no test and the checks of the project decide');
  });
});
