import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { z } from 'zod';

/**
 * Read a JSON file and validate it; a missing file gives the fallback
 *
 * @param {string} path
 * @param {z.ZodType<T>} schema
 * @param {T} fallback
 *
 * @throws {Error} When the file exists but is not valid JSON of the schema
 *
 * @returns {Promise<T>}
 */
export async function readJSONFile<T>(path: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  let text: string;

  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return fallback;
    }

    throw error;
  }

  return schema.parse(JSON.parse(text));
}

/**
 * Writes in progress by path: a write of a path waits for the one before it
 *
 * @type {Map<string, Promise<void>>}
 */
const WRITES = new Map<string, Promise<void>>();

/**
 * Number of the next temporary file of this process
 *
 * @type {{ next: number }}
 */
const TEMPORARY_FILES = { next: 0 };

/**
 * One write: a temporary file of its own next to the target, then a rename — a crash never leaves half a file
 *
 * @param {string} path
 * @param {unknown} value
 *
 * @returns {Promise<void>}
 */
async function writeNow(path: string, value: unknown): Promise<void> {
  TEMPORARY_FILES.next += 1;

  const temporaryPath = `${path}.${process.pid}.${TEMPORARY_FILES.next}.tmp`;

  await mkdir(dirname(path), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, path);
}

/**
 * Write a JSON file atomically. Writes of one path run one after another, in the order they were asked, so the last
 * one wins and two writes never share a temporary file
 *
 * @param {string} path
 * @param {unknown} value
 *
 * @throws {Error} When the file cannot be written
 *
 * @returns {Promise<void>}
 */
export async function writeJSONFile(path: string, value: unknown): Promise<void> {
  /** The value as it is now: the caller may change it while the write waits its turn */
  const snapshot = JSON.parse(JSON.stringify(value)) as unknown;
  const current = (WRITES.get(path) ?? Promise.resolve()).catch(() => undefined).then(async () => writeNow(path, snapshot));

  WRITES.set(path, current);

  try {
    await current;
  } finally {
    if (WRITES.get(path) === current) {
      WRITES.delete(path);
    }
  }
}
