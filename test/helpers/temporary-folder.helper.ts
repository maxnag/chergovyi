import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A new empty folder in the temporary folder of the system
 *
 * @param {string} prefix
 *
 * @returns {Promise<string>}
 */
export async function temporaryFolder(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `chergovyi-${prefix}-`));
}
