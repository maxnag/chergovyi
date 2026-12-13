import { describe, expect, it } from 'vitest';

import { listOf } from './list.helper.js';

describe('listOf', () => {
  it('should put each item in backticks, joined by commas', () => {
    expect(listOf(['src/**', '**/*.spec.ts'])).toBe('`src/**`, `**/*.spec.ts`');
  });

  it('should give a dash for an empty list and keep a backtick from closing the code', () => {
    expect(listOf([])).toBe('—');
    expect(listOf(['a`b'])).toBe("`a'b`");
  });
});
