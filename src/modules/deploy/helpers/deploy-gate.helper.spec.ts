import { describe, expect, it } from 'vitest';

import { deployRefusalOf } from './deploy-gate.helper.js';

/**
 * Files only the owner of the fictional target changes
 *
 * @type {readonly string[]}
 */
const OWNER_PATHS = ['src/migrations/**'];

describe('deployRefusalOf', () => {
  it('should let a release of sources through', () => {
    expect(deployRefusalOf(['src/order.service.ts', 'CHANGELOG.md'], OWNER_PATHS, false)).toBeUndefined();
    expect(deployRefusalOf([], OWNER_PATHS, false)).toBeUndefined();
  });

  it('should refuse a release that changes a migration, even when the target installs', () => {
    expect(deployRefusalOf(['src/order.service.ts', 'src/migrations/0007-total.ts'], OWNER_PATHS, true)).toBe(
      'the release changes files only the owner changes, such as migrations: src/migrations/0007-total.ts'
    );
  });

  it('should refuse a release with a new lock when the target has no install command, and let it through with one', () => {
    expect(deployRefusalOf(['pnpm-lock.yaml'], OWNER_PATHS, false)).toBe(
      'the release changes dependencies and deploy.install is empty: pnpm-lock.yaml'
    );
    expect(deployRefusalOf(['apps/api/package-lock.json'], OWNER_PATHS, false)).toContain('apps/api/package-lock.json');
    expect(deployRefusalOf(['pnpm-lock.yaml'], OWNER_PATHS, true)).toBeUndefined();
  });

  it('should let a manifest through without its lock: release-please changes its version in every release', () => {
    expect(deployRefusalOf(['package.json', 'apps/api/package.json'], OWNER_PATHS, false)).toBeUndefined();
  });

  it('should name at most five files and count the rest', () => {
    const migrations = Array.from({ length: 7 }, (_, index) => `src/migrations/000${index}.ts`);

    expect(deployRefusalOf(migrations, OWNER_PATHS, true)).toBe(
      'the release changes files only the owner changes, such as migrations: src/migrations/0000.ts, src/migrations/0001.ts, src/migrations/0002.ts, src/migrations/0003.ts, src/migrations/0004.ts and 2 more'
    );
  });
});
