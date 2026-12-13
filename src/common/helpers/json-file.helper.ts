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
 * Write a JSON file atomically: a temporary file next to it, then a rename — a crash never leaves half a file
 *
 * @param {string} path
 * @param {unknown} value
 *
 * @returns {Promise<void>}
 */
export async function writeJSONFile(path: string, value: unknown): Promise<void> {
  const temporaryPath = `${path}.${process.pid}.tmp`;

  await mkdir(dirname(path), { recursive: true });
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, path);
}
