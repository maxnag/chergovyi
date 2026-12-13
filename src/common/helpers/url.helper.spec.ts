import { describe, expect, it } from 'vitest';

import { withoutTrailingSlash } from './url.helper.js';

describe('withoutTrailingSlash', () => {
  it('should drop every trailing slash', () => {
    expect(withoutTrailingSlash('https://tracker.example/')).toBe('https://tracker.example');
    expect(withoutTrailingSlash('https://tracker.example///')).toBe('https://tracker.example');
  });

  it('should leave an address without a trailing slash alone', () => {
    expect(withoutTrailingSlash('https://tracker.example/api')).toBe('https://tracker.example/api');
    expect(withoutTrailingSlash('')).toBe('');
  });
});
