import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { temporaryFolder } from '../../../../test/helpers/temporary-folder.helper.js';
import { tailLogFiles } from './log-tail.helper.js';

describe('tailLogFiles', () => {
  let folder: string;

  beforeAll(async () => {
    folder = await temporaryFolder('tail');
    await writeFile(join(folder, 'api.log'), 'one\ntwo\n\nthree\nfour\n');
    await writeFile(join(folder, 'web.log'), 'only\n');
    await writeFile(join(folder, 'empty.log'), '');
    await writeFile(join(folder, 'big.log'), `${'old\n'.repeat(20_000)}last\n`);
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('should give the last non-empty lines of each file under its name', async () => {
    expect(await tailLogFiles([join(folder, 'api.log'), join(folder, 'web.log')], 2)).toBe(
      '--- api.log ---\nthree\nfour\n--- web.log ---\nonly'
    );
  });

  it('should skip a missing or an empty file', async () => {
    expect(await tailLogFiles([join(folder, 'missing.log'), join(folder, 'empty.log')], 5)).toBe('');
  });

  it('should read only the end of a big file', async () => {
    const tail = await tailLogFiles([join(folder, 'big.log')], 3);

    expect(tail).toBe('--- big.log ---\nold\nold\nlast');
  });
});
