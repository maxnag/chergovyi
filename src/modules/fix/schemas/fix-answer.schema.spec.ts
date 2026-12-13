import { describe, expect, it } from 'vitest';

import { fixAnswerSchema } from './fix-answer.schema.js';

/**
 * An answer of the fix agent that passes
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const ANSWER: Readonly<Record<string, unknown>> = {
  commit_subject: 'fix(order): refuse to pay for an empty cart',
  commit_body: ['Check the cart before paying', 'Add the regression spec'],
  summary: 'Paying for an empty cart is refused.',
  suspicious_input: false
};

describe('fixAnswerSchema', () => {
  it('should take a subject of Conventional Commits of type fix, with or without a scope', () => {
    expect(fixAnswerSchema.safeParse(ANSWER).success).toBe(true);
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_subject: 'fix: refuse an empty cart' }).success).toBe(true);
  });

  it('should refuse another type, a second line and more than 72 characters', () => {
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_subject: 'feat: pay' }).success).toBe(false);
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_subject: 'fix: pay\nmore' }).success).toBe(false);
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_subject: `fix: ${'x'.repeat(68)}` }).success).toBe(false);
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_subject: `fix: ${'x'.repeat(67)}` }).success).toBe(true);
  });

  it('should take two to four points of the body', () => {
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_body: ['one'] }).success).toBe(false);
    expect(fixAnswerSchema.safeParse({ ...ANSWER, commit_body: ['1', '2', '3', '4', '5'] }).success).toBe(false);
  });
});
