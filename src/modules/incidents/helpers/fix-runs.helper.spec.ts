import { describe, expect, it } from 'vitest';

import { runsOf } from './fix-runs.helper.js';

describe('runsOf', () => {
  it('should give no runs to an incident without a fix', () => {
    expect(runsOf(undefined)).toBe(0);
  });

  it('should count a fix written before runs were counted as one run', () => {
    expect(runsOf({ status: 'failed' as never, attempts: 0, startedAt: '2026-01-01T11:00:00.000Z' })).toBe(1);
  });

  it('should give the runs of the fix', () => {
    expect(runsOf({ status: 'failed' as never, attempts: 0, runs: 2, startedAt: '2026-01-01T11:00:00.000Z' })).toBe(2);
  });
});
