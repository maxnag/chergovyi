import { describe, expect, it } from 'vitest';

import { withoutFences } from './fence.helper.js';

describe('withoutFences', () => {
  it('should replace backtick and tilde fences', () => {
    expect(withoutFences('a ``` b ~~~ c')).toBe("a ''' b ''' c");
  });

  it('should leave single and double backticks alone', () => {
    expect(withoutFences('`x` and ``y``')).toBe('`x` and ``y``');
  });
});
