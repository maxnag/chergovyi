import { cp, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Root of the repository
 *
 * @type {string}
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Copy every prompt file of `src` to the same place in `dist`: the build of TypeScript leaves them out
 *
 * @returns {Promise<void>}
 */
async function copyPrompts() {
  const source = join(ROOT, 'src');
  const entries = await readdir(source, { recursive: true, withFileTypes: true });
  const prompts = entries.filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.parentPath.endsWith('prompts'));

  await Promise.all(
    prompts.map(entry => {
      const from = join(entry.parentPath, entry.name);

      return cp(from, join(ROOT, 'dist', relative(source, from)));
    })
  );
}

await copyPrompts();
