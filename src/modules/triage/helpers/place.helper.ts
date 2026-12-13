import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * The place of the cause the agent named, as `file:line` or `file`, when the file exists inside the repository.
 * Anything else — an absolute path, a way out through `..` or a link, a missing file — gives nothing: the agent's
 * answer is not trusted
 *
 * @param {string} repositoryPath
 * @param {string | null} file Relative to the repository
 * @param {number | null} line
 *
 * @returns {Promise<string | undefined>}
 */
export async function placeInRepository(repositoryPath: string, file: string | null, line: number | null): Promise<string | undefined> {
  if (!file || isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    return undefined;
  }

  try {
    const root = await realpath(repositoryPath);
    const real = await realpath(resolve(root, file));
    const inside = relative(root, real);

    if (inside === '' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !(await stat(real)).isFile()) {
      return undefined;
    }

    return line ? `${inside}:${line}` : inside;
  } catch {
    return undefined;
  }
}
