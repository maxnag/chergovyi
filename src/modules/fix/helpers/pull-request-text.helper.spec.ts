import { describe, expect, it } from 'vitest';

import { pullRequestBody, pullRequestTitle } from './pull-request-text.helper.js';

/**
 * The ticket of the fictional target
 *
 * @type {{ id: string, url: string }}
 */
const TICKET = { id: 'SHOP-12', url: 'https://tracker.example/issue/SHOP-12' };

describe('pullRequestTitle', () => {
  it('should keep the subject of the commit as it is', () => {
    expect(pullRequestTitle('fix(order): keep the total of an empty cart')).toBe('fix(order): keep the total of an empty cart');
  });

  it('should keep only the first line and mask it', () => {
    expect(pullRequestTitle('fix: mail jane.doe@example.org\nsecond line')).toBe('fix: mail [email]');
  });

  it('should cut a title past 100 characters', () => {
    expect(pullRequestTitle(`fix: ${'keep the total '.repeat(20)}`)).toHaveLength(100);
  });
});

describe('pullRequestBody', () => {
  it('should hold the reason, the files, a working link to the ticket and the model, one paragraph each', () => {
    expect(
      pullRequestBody('The total of an empty cart is 0.', ['src/order.ts'], TICKET, { runner: 'claude-code', model: 'claude-sonnet-5-5' })
    ).toBe(
      [
        'The total of an empty cart is 0.',
        'Files: `src/order.ts`',
        'Ticket: [SHOP-12](https://tracker.example/issue/SHOP-12)',
        'Fixed by: claude-code (claude-sonnet-5-5)'
      ].join('\n\n')
    );
  });

  it('should make the words of the model inert: no working address, no HTML, no image, no e-mail address', () => {
    const body = pullRequestBody(
      'See https://evil.example/x and <img src=x> ![p](https://evil.example/p.png), mail jane.doe@example.org',
      ['src/order.ts'],
      TICKET,
      undefined
    );
    const reason = body.split('\n\n')[0] ?? '';

    expect(reason).not.toContain('https://');
    expect(reason).not.toMatch(/(?<!\\)<img/);
    expect(reason).not.toContain('jane.doe');
    expect(reason).toContain('[image removed]');
  });

  it('should list five files and count the rest', () => {
    const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts'];

    expect(pullRequestBody('Why.', files, TICKET, undefined)).toContain('Files: `a.ts`, `b.ts`, `c.ts`, `d.ts`, `e.ts` and 2 more');
    expect(pullRequestBody('Why.', files.slice(0, 5), TICKET, undefined)).toContain('Files: `a.ts`, `b.ts`, `c.ts`, `d.ts`, `e.ts`\n');
  });

  it('should cut a long reason to 600 characters', () => {
    expect(pullRequestBody('keep the total '.repeat(100), ['a.ts'], TICKET, undefined).split('\n\n')[0]).toHaveLength(600);
  });

  it('should say so when the reason or the model is unknown', () => {
    const body = pullRequestBody(undefined, ['a.ts'], TICKET, undefined);

    expect(body.startsWith('Fix of an incident found by the on-call agent.')).toBe(true);
    expect(body.endsWith('Fixed by: unknown')).toBe(true);
    expect(pullRequestBody('Why.', ['a.ts'], TICKET, { runner: 'claude-code' })).toContain('Fixed by: claude-code');
  });
});
