import { describe, expect, it } from 'vitest';

import { renderTemplate } from './template.helper.js';

describe('renderTemplate', () => {
  it('should fill every placeholder', () => {
    expect(renderTemplate('{{a}} and {{b}}, {{a}}', { a: '1', b: '2' })).toBe('1 and 2, 1');
  });

  it('should fill in one pass: a value that holds a placeholder stays as it is', () => {
    expect(renderTemplate('{{sample}} / {{secret}}', { sample: 'log says {{secret}}', secret: 'x' })).toBe('log says {{secret}} / x');
  });

  it('should refuse a placeholder without a value', () => {
    expect(() => renderTemplate('{{missing}}', {})).toThrow('The template needs {{missing}}');
  });
});
