import { describe, expect, it } from 'vitest';

import type { IReleaseTag } from '../interfaces/release-tag.interface.js';
import { carriesMerge, newestReleaseBefore, newestReleaseWithFix, releaseTagsOf } from './release-tag.helper.js';

/**
 * Tags of releases by default
 *
 * @type {string}
 */
const PATTERN = String.raw`^v\d+\.\d+\.\d+$`;

/**
 * A line of `git for-each-ref` for a tag
 *
 * @param {readonly string[]} fields Name, object, commit of an annotated tag, date, date of its commit
 *
 * @returns {string}
 */
function line(fields: readonly string[]): string {
  return fields.join('\0');
}

/**
 * A release made at a moment
 *
 * @param {string} version
 * @param {string} committedAt
 *
 * @returns {IReleaseTag}
 */
function release(version: string, committedAt: string): IReleaseTag {
  return { tag: `v${version}`, version, commit: `c${version}`, committedAt };
}

describe('releaseTagsOf', () => {
  it('should read lightweight and annotated tags, newest version first', () => {
    const output = [
      line(['v1.9.0', 'aaa', '', '2026-01-01T10:00:00+02:00', '']),
      line(['v1.10.0', 'tagobject', 'bbb', '', '2026-01-02T10:00:00Z'])
    ].join('\n');

    expect(releaseTagsOf(output, PATTERN)).toEqual([
      { tag: 'v1.10.0', version: '1.10.0', commit: 'bbb', committedAt: '2026-01-02T10:00:00.000Z' },
      { tag: 'v1.9.0', version: '1.9.0', commit: 'aaa', committedAt: '2026-01-01T08:00:00.000Z' }
    ]);
  });

  it('should leave out tags outside the pattern and lines without a date', () => {
    const output = [
      line(['nightly', 'aaa', '', '2026-01-01T10:00:00Z', '']),
      line(['v2.0.0-rc.1', 'bbb', '', '2026-01-01T10:00:00Z', '']),
      line(['v2.0.0', 'ccc', '', '', '']),
      ''
    ].join('\n');

    expect(releaseTagsOf(output, PATTERN)).toEqual([]);
  });

  it('should follow the pattern of the target', () => {
    const output = line(['api-v3.1.0', 'aaa', '', '2026-01-01T10:00:00Z', '']);

    expect(releaseTagsOf(output, String.raw`^api-v\d+\.\d+\.\d+$`)).toMatchObject([{ tag: 'api-v3.1.0', version: '3.1.0' }]);
  });
});

describe('newestReleaseWithFix and carriesMerge', () => {
  const tags = [release('1.3.0', '2026-01-03T10:00:00.000Z'), release('1.2.0', '2026-01-02T10:00:00.000Z')];

  it('should take the newest release made not earlier than a merge', () => {
    expect(newestReleaseWithFix(tags, ['2026-01-01T09:00:00Z'])?.tag).toBe('v1.3.0');
    expect(newestReleaseWithFix(tags, ['2026-01-03T10:00:00Z'])?.tag).toBe('v1.3.0');
  });

  it('should find nothing while the release of every fix is still to come', () => {
    expect(newestReleaseWithFix(tags, ['2026-01-03T10:00:00.001Z'])).toBeUndefined();
    expect(newestReleaseWithFix(tags, [])).toBeUndefined();
  });

  it('should tell which fixes a release carries, a merge at the moment of the release included', () => {
    expect(carriesMerge(tags[1] as IReleaseTag, '2026-01-02T10:00:00Z')).toBe(true);
    expect(carriesMerge(tags[1] as IReleaseTag, '2026-01-02T10:00:00.001Z')).toBe(false);
  });
});

describe('newestReleaseBefore', () => {
  const tags = [
    release('1.3.0', '2026-01-03T10:00:00Z'),
    release('1.2.0', '2026-01-02T10:00:00Z'),
    release('1.1.0', '2026-01-01T10:00:00Z')
  ];

  it('should take the newest release older than the version', () => {
    expect(newestReleaseBefore(tags, '1.3.0')?.tag).toBe('v1.2.0');
    expect(newestReleaseBefore(tags, '1.2.5')?.tag).toBe('v1.2.0');
  });

  it('should find nothing below the first release', () => {
    expect(newestReleaseBefore(tags, '1.1.0')).toBeUndefined();
  });
});
