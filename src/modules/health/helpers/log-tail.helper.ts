import { open } from 'node:fs/promises';
import { basename } from 'node:path';

/**
 * Bytes read from the end of a file — 32 KiB
 *
 * @type {number}
 */
const TAIL_BYTES = 32 * 1024;

/**
 * The last lines of a file, or nothing when it cannot be read
 *
 * @param {string} path
 * @param {number} lines
 *
 * @returns {Promise<string | undefined>}
 */
async function tailOf(path: string, lines: number): Promise<string | undefined> {
  try {
    const file = await open(path, 'r');

    try {
      const { size } = await file.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);

      await file.read(buffer, 0, length, size - length);

      return buffer.toString('utf8').split('\n').filter(Boolean).slice(-lines).join('\n');
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * The last lines of each log file, headed by its name: what a crashed process wrote before Loki could get it
 *
 * @param {readonly string[]} paths
 * @param {number} lines Lines per file
 *
 * @returns {Promise<string>}
 */
export async function tailLogFiles(paths: readonly string[], lines: number): Promise<string> {
  const tails = await Promise.all(paths.map(async path => ({ path, tail: await tailOf(path, lines) })));

  return tails
    .filter(({ tail }) => tail)
    .map(({ path, tail }) => `--- ${basename(path)} ---\n${tail}`)
    .join('\n');
}
