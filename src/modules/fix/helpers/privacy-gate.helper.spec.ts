import { describe, expect, it } from 'vitest';

import { privacyFindingsOf } from './privacy-gate.helper.js';

/**
 * A diff of one file without context, as `git diff --unified=0` prints it
 *
 * @param {string} file
 * @param {string} hunks
 *
 * @returns {string}
 */
function diffOf(file: string, hunks: string): string {
  return [`diff --git a/${file} b/${file}`, 'index 1111111..2222222 100644', `--- a/${file}`, `+++ b/${file}`, hunks].join('\n');
}

describe('privacyFindingsOf', () => {
  it('should find nothing in added lines masking leaves alone', () => {
    const diff = diffOf('src/order.ts', ['@@ -10 +10 @@ export class Order', '-  return total;', '+  return total ?? 0;'].join('\n'));

    expect(privacyFindingsOf(diff)).toEqual([]);
  });

  it('should name the file and the line of an added e-mail address, a phone, a token and a query string', () => {
    const diff = diffOf(
      'src/order.spec.ts',
      [
        '@@ -0,0 +5,4 @@',
        "+const mail = 'jane.doe@example.org';",
        "+const phone = '+380 44 123 45 67';",
        "+const header = 'Bearer abcdefghijklmnop';",
        "+const url = '/orders?token=abc';"
      ].join('\n')
    );

    expect(privacyFindingsOf(diff)).toEqual(['src/order.spec.ts:5', 'src/order.spec.ts:6', 'src/order.spec.ts:7', 'src/order.spec.ts:8']);
  });

  it('should never quote the line itself', () => {
    const diff = diffOf('src/a.ts', ['@@ -0,0 +1 @@', "+const mail = 'jane.doe@example.org';"].join('\n'));

    expect(privacyFindingsOf(diff).join(' ')).not.toContain('jane.doe');
  });

  it('should leave alone removed lines and lines of the header', () => {
    const diff = diffOf('src/a.ts', ['@@ -3 +2,0 @@', "-const mail = 'jane.doe@example.org';"].join('\n'));

    expect(privacyFindingsOf(diff)).toEqual([]);
  });

  it('should count lines from the start of each hunk and of each file', () => {
    const diff = [
      diffOf('src/a.ts', ['@@ -1 +1 @@', '-a', '+b', '@@ -20,0 +21,2 @@', '+c', "+const mail = 'jane.doe@example.org';"].join('\n')),
      diffOf('src/b.ts', ['@@ -0,0 +1,2 @@', "+const x = 'jane.doe@example.org';", '+y'].join('\n'))
    ].join('\n');

    expect(privacyFindingsOf(diff)).toEqual(['src/a.ts:22', 'src/b.ts:1']);
  });

  it('should take an added line that looks like a header for a line, not for a new file', () => {
    const diff = diffOf('src/a.ts', ['@@ -0,0 +1,2 @@', '+++ b/src/other.ts', "+const mail = 'jane.doe@example.org';"].join('\n'));

    expect(privacyFindingsOf(diff)).toEqual(['src/a.ts:2']);
  });

  it('should leave alone a removed file', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      "-const mail = 'jane.doe@example.org';"
    ].join('\n');

    expect(privacyFindingsOf(diff)).toEqual([]);
  });
});
