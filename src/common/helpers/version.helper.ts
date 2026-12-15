/**
 * A version of a release: `1.2.3`, with an optional pre-release after a dash; bounded parts keep the search linear
 *
 * @type {RegExp}
 */
const VERSION_PATTERN = /(?<!\d)(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z.-]{1,64}))?/;

/**
 * Parts of a version
 */
interface IVersionParts {
  /**
   * Major, minor and patch numbers
   *
   * @var {readonly number[]}
   */
  readonly numbers: readonly number[];

  /**
   * Pre-release, such as `rc.1`; a version without one is newer than any with one
   *
   * @var {string | undefined}
   */
  readonly preRelease?: string;
}

/**
 * Parts of the first version found in a text
 *
 * @param {string} text
 *
 * @returns {IVersionParts | undefined}
 */
function partsOf(text: string): IVersionParts | undefined {
  const match = VERSION_PATTERN.exec(text);

  return match ? { numbers: [+(match[1] ?? 0), +(match[2] ?? 0), +(match[3] ?? 0)], preRelease: match[4] } : undefined;
}

/**
 * The version in a text, such as a tag `v1.2.3` or a `service_version` of a line; nothing when there is none
 *
 * @param {string | undefined} text
 *
 * @returns {string | undefined}
 */
export function versionOf(text: string | undefined): string | undefined {
  return text ? VERSION_PATTERN.exec(text)?.[0] : undefined;
}

/**
 * Order of two versions by their numbers, then by their pre-release; text without a version is older than any version
 *
 * @param {string} left
 * @param {string} right
 *
 * @returns {number} Negative when left is older, positive when newer, zero when equal
 */
export function compareVersions(left: string, right: string): number {
  const [a, b] = [partsOf(left), partsOf(right)];

  if (!a || !b) {
    return +Boolean(a) - +Boolean(b);
  }

  const numbers = a.numbers.map((value, index) => value - (b.numbers[index] ?? 0)).find(difference => difference !== 0);

  if (numbers !== undefined) {
    return numbers;
  }

  if (a.preRelease === b.preRelease) {
    return 0;
  }

  if (!a.preRelease || !b.preRelease) {
    return a.preRelease ? -1 : 1;
  }

  return a.preRelease.localeCompare(b.preRelease, 'en', { numeric: true });
}
