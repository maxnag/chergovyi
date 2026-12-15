import { compareVersions, versionOf } from '../../../common/helpers/version.helper.js';
import type { IReleaseTag } from '../interfaces/release-tag.interface.js';

/**
 * Fields of one tag in the answer of `git for-each-ref`, separated by NUL: the name, the object, the commit of an
 * annotated tag, the date of a commit, the date of the commit of an annotated tag
 *
 * @type {string}
 */
export const TAG_FORMAT =
  '%(refname:strip=2)%00%(objectname)%00%(*objectname)%00%(committerdate:iso-strict)%00%(*committerdate:iso-strict)';

/**
 * Tags of releases in the answer of `git for-each-ref` with `TAG_FORMAT`, newest version first. A tag that does not
 * match the pattern or holds no version is left out
 *
 * @param {string} output One tag per line
 * @param {string} tagPattern Regular expression of the tags of a release
 *
 * @returns {IReleaseTag[]}
 */
export function releaseTagsOf(output: string, tagPattern: string): IReleaseTag[] {
  const pattern = new RegExp(tagPattern);

  return output
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      const [tag = '', object = '', peeledObject = '', date = '', peeledDate = ''] = line.split('\0');
      const version = versionOf(tag);
      const committedAt = peeledDate || date;

      if (!pattern.test(tag) || !version || !committedAt) {
        return [];
      }

      return [{ tag, version, commit: peeledObject || object, committedAt: new Date(committedAt).toISOString() }];
    })
    .sort((left, right) => compareVersions(right.version, left.version));
}

/**
 * The newest release made not earlier than a merge: it carries the merged fix. Squash merges and release commits are
 * both made by GitHub, so their times compare
 *
 * @param {readonly IReleaseTag[]} tags Newest first
 * @param {readonly string[]} mergedAt Moments of the merges of the fixes waiting for a release
 *
 * @returns {IReleaseTag | undefined}
 */
export function newestReleaseWithFix(tags: readonly IReleaseTag[], mergedAt: readonly string[]): IReleaseTag | undefined {
  return tags.find(tag => mergedAt.some(moment => Date.parse(moment) <= Date.parse(tag.committedAt)));
}

/**
 * Whether a release carries a fix merged at a moment
 *
 * @param {IReleaseTag} tag
 * @param {string} mergedAt
 *
 * @returns {boolean}
 */
export function carriesMerge(tag: IReleaseTag, mergedAt: string): boolean {
  return Date.parse(mergedAt) <= Date.parse(tag.committedAt);
}

/**
 * The newest release older than a version: where a rollback goes when the folder stood on no release
 *
 * @param {readonly IReleaseTag[]} tags Newest first
 * @param {string} version
 *
 * @returns {IReleaseTag | undefined}
 */
export function newestReleaseBefore(tags: readonly IReleaseTag[], version: string): IReleaseTag | undefined {
  return tags.find(tag => compareVersions(tag.version, version) < 0);
}
