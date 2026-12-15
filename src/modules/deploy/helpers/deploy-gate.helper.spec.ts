import { describe, expect, it } from 'vitest';

import { deployRefusalOf, isVersionBump } from './deploy-gate.helper.js';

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
      'it changes files of fix.ownerPaths, such as migrations: src/migrations/0007-total.ts'
    );
  });

  it('should refuse a release with a new lock when the target has no install command, and let it through with one', () => {
    expect(deployRefusalOf(['pnpm-lock.yaml'], OWNER_PATHS, false)).toBe(
      'it changes a lock of dependencies and deploy.install is empty: pnpm-lock.yaml'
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
      'it changes files of fix.ownerPaths, such as migrations: src/migrations/0000.ts, src/migrations/0001.ts, src/migrations/0002.ts, src/migrations/0003.ts, src/migrations/0004.ts and 2 more'
    );
  });
});

describe('isVersionBump', () => {
  /**
   * A manifest of the fictional package
   *
   * @param {Record<string, unknown>} changes
   *
   * @returns {string}
   */
  function manifest(changes: Record<string, unknown> = {}): string {
    return `${JSON.stringify({ name: '@shop/db', version: '1.2.0', private: true, dependencies: { pg: '8.0.0' }, ...changes }, null, 2)}\n`;
  }

  it('should be true when only the version changed', () => {
    expect(isVersionBump(manifest(), manifest({ version: '1.3.0' }))).toBe(true);
  });

  it('should be true for the same text and for a version added or removed', () => {
    expect(isVersionBump(manifest(), manifest())).toBe(true);
    expect(isVersionBump(manifest({ version: undefined }), manifest())).toBe(true);
  });

  it('should be false when anything besides the version changed', () => {
    expect(isVersionBump(manifest(), manifest({ version: '1.3.0', dependencies: { pg: '9.0.0' } }))).toBe(false);
    expect(isVersionBump(manifest(), manifest({ scripts: { migrate: 'tool migrate' } }))).toBe(false);
  });

  it('should be false when a side is missing: the file was added or deleted', () => {
    expect(isVersionBump(undefined, manifest())).toBe(false);
    expect(isVersionBump(manifest(), undefined)).toBe(false);
  });

  it('should be false for a text that is no JSON object', () => {
    expect(isVersionBump('{ "version": ', manifest())).toBe(false);
    expect(isVersionBump('[1]', '[1]')).toBe(false);
    expect(isVersionBump('null', 'null')).toBe(false);
  });
});
