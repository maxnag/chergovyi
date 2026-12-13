import { describe, expect, it } from 'vitest';

import { branchNameOf } from './branch-name.helper.js';

describe('branchNameOf', () => {
  it('should name the branch by the ticket and the words of the summary', () => {
    expect(branchNameOf('SHOP-12', 'Payment fails for an empty cart')).toBe('fix/shop-12-payment-fails-for-an-empty-cart');
  });

  it('should keep only lowercase letters, digits and single hyphens', () => {
    expect(branchNameOf('SHOP-12', '  `Order.total` is NaN — again!! ')).toBe('fix/shop-12-order-total-is-nan-again');
  });

  it('should cut at a whole word within 50 characters and never end with a hyphen', () => {
    const name = branchNameOf('SHOP-12', 'pending card sweep query uses a nonexistent column of resumes');

    expect(name).toBe('fix/shop-12-pending-card-sweep-query-uses-a');
    expect(name.length).toBeLessThanOrEqual(50);
    expect(name.endsWith('-')).toBe(false);
  });

  it('should cut a single long word to the limit and keep a name without words', () => {
    expect(branchNameOf('x'.repeat(60), '')).toBe(`fix/${'x'.repeat(46)}`);
    expect(branchNameOf('SHOP-12', '!!!')).toBe('fix/shop-12');
  });
});
