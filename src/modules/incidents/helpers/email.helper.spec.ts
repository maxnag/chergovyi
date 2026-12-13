import { describe, expect, it } from 'vitest';

import { replaceEmails } from './email.helper.js';

describe('replaceEmails', () => {
  it('should replace an address and keep the punctuation around it', () => {
    expect(replaceEmails('Mail <olena@example.com>, then (taras@mail.example).', '[email]')).toBe('Mail <[email]>, then ([email]).');
  });

  it('should keep the spaces between words', () => {
    expect(replaceEmails('a  olena@example.com\tb', 'X')).toBe('a  X\tb');
  });

  it('should leave an address with credentials to the masking of addresses', () => {
    expect(replaceEmails('postgres://admin:pass@db.example/shop', 'X')).toBe('postgres://admin:pass@db.example/shop');
    expect(replaceEmails('mailto:olena@example.com', 'X')).toBe('X');
  });

  it('should leave words that are not addresses alone', () => {
    expect(replaceEmails('@scope/pkg a@b user@host. two@@x.example @', 'X')).toBe('@scope/pkg a@b user@host. two@@x.example @');
  });
});
