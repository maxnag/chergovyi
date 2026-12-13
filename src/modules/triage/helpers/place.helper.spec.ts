import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { placeInRepository } from './place.helper.js';

describe('placeInRepository', () => {
  let root: string;
  let repository: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'chergovyi-place-'));
    repository = join(root, 'repo');
    await mkdir(join(repository, 'src'), { recursive: true });
    await writeFile(join(repository, 'src', 'order.ts'), 'x');
    await writeFile(join(root, 'outside.txt'), 'x');
    await symlink(join(root, 'outside.txt'), join(repository, 'src', 'link.ts'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('should give file:line or the file for a file inside the repository', async () => {
    expect(await placeInRepository(repository, 'src/order.ts', 12)).toBe('src/order.ts:12');
    expect(await placeInRepository(repository, 'src/order.ts', null)).toBe('src/order.ts');
  });

  it('should give nothing for a path that leaves the repository', async () => {
    expect(await placeInRepository(repository, '../outside.txt', 1)).toBeUndefined();
    expect(await placeInRepository(repository, join(root, 'outside.txt'), 1)).toBeUndefined();
    expect(await placeInRepository(repository, 'src/link.ts', 1)).toBeUndefined();
    expect(await placeInRepository(repository, 'src/../src/order.ts', 1)).toBeUndefined();
  });

  it('should give nothing for a folder, a missing file or no file', async () => {
    expect(await placeInRepository(repository, 'src', 1)).toBeUndefined();
    expect(await placeInRepository(repository, 'src/missing.ts', 1)).toBeUndefined();
    expect(await placeInRepository(repository, null, 1)).toBeUndefined();
  });
});
