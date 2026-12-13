import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { temporaryFolder } from '../../../test/helpers/temporary-folder.helper.js';
import { readJSONFile, writeJSONFile } from './json-file.helper.js';

/**
 * Shape of the files in these tests
 */
const fileSchema = z.object({ count: z.number() });

describe('json-file helpers', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await temporaryFolder('json');
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  describe('readJSONFile', () => {
    it('should read and check a file', async () => {
      await writeFile(join(folder, 'a.json'), '{"count":3}');

      expect(await readJSONFile(join(folder, 'a.json'), fileSchema, { count: 0 })).toEqual({ count: 3 });
    });

    it('should give the fallback for a missing file', async () => {
      expect(await readJSONFile(join(folder, 'missing.json'), fileSchema, { count: 0 })).toEqual({ count: 0 });
    });

    it('should fail on a file of another shape or broken JSON', async () => {
      await writeFile(join(folder, 'shape.json'), '{"count":"x"}');
      await writeFile(join(folder, 'broken.json'), '{');

      await expect(readJSONFile(join(folder, 'shape.json'), fileSchema, { count: 0 })).rejects.toThrow();
      await expect(readJSONFile(join(folder, 'broken.json'), fileSchema, { count: 0 })).rejects.toThrow();
    });
  });

  describe('writeJSONFile', () => {
    it('should create the folder and write the file', async () => {
      await writeJSONFile(join(folder, 'deep', 'a.json'), { count: 1 });

      expect(JSON.parse(await readFile(join(folder, 'deep', 'a.json'), 'utf8'))).toEqual({ count: 1 });
    });

    it('should finish every write of one file at the same time, the last one winning, and leave no temporary file', async () => {
      const path = join(folder, 'a.json');

      await Promise.all(Array.from({ length: 20 }, async (_, count) => writeJSONFile(path, { count })));

      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ count: 19 });
      expect(await readdir(folder)).toEqual(['a.json']);
    });

    it('should write the value as it was when the write was asked', async () => {
      const path = join(folder, 'a.json');
      const value = { count: 1 };
      const first = writeJSONFile(path, { count: 0 });
      const second = writeJSONFile(path, value);

      value.count = 99;
      await Promise.all([first, second]);

      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ count: 1 });
    });
  });
});
