/**
 * Globs of one part of the project
 *
 * @param {string} dir folder of the part, `.` for the whole project
 * @param {string[]} globs
 *
 * @returns {string[]}
 */
export function within(dir, globs) {
  return dir === '.' ? globs : globs.map(glob => `${dir}/${glob}`);
}
