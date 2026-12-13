import { describe, expect, it } from 'vitest';

import { diffRefusalOf, matchesAny } from './diff-gate.helper.js';

/**
 * Paths of a fictional target
 *
 * @type {{ editablePaths: string[], ownerPaths: string[] }}
 */
const RULES = { editablePaths: ['src/**', 'packages/*/src/**'], ownerPaths: ['src/migrations/**'] };

describe('diffRefusalOf', () => {
  it('should let through sources and specs inside the editable paths', () => {
    expect(diffRefusalOf(['src/order.service.ts', 'src/order.service.spec.ts', 'packages/shared/src/money.ts'], RULES)).toBeUndefined();
    expect(diffRefusalOf([], RULES)).toBeUndefined();
  });

  it('should refuse a file outside the editable paths', () => {
    expect(diffRefusalOf(['index.ts'], RULES)).toBe('index.ts: outside the editable paths');
    expect(diffRefusalOf(['packages/shared/test/a.ts'], RULES)).toBe('packages/shared/test/a.ts: outside the editable paths');
  });

  it('should keep the paths of the owner even inside the editable ones', () => {
    expect(diffRefusalOf(['src/migrations/0001.ts'], RULES)).toBe('src/migrations/0001.ts: only the owner changes it');
  });

  it('should refuse CI, dependencies, configuration and secrets whatever the settings say', () => {
    const everything = { editablePaths: ['**', '.*/**', '.*'], ownerPaths: [] };

    for (const file of [
      '.github/workflows/ci.yml',
      '.claude/settings.json',
      '.husky/pre-commit',
      '.git/config',
      'package.json',
      'src/package.json',
      'pnpm-lock.yaml',
      'package-lock.json',
      'yarn.lock',
      'pnpm-workspace.yaml',
      '.env',
      'src/.env.local',
      'vitest.config.mts',
      'tsconfig.json',
      'tsconfig.build.json'
    ]) {
      expect(diffRefusalOf([file], everything)).toBe(`${file}: CI, dependencies, configuration or secrets`);
    }
  });

  it('should refuse a path that leaves the repository', () => {
    expect(diffRefusalOf(['/etc/hosts'], RULES)).toBe('/etc/hosts: outside the repository');
    expect(diffRefusalOf(['src/../../x.ts'], RULES)).toBe('src/../../x.ts: outside the repository');
  });

  it('should name every refused file', () => {
    expect(diffRefusalOf(['src/a.ts', 'package.json', 'index.ts'], RULES)).toBe(
      'package.json: CI, dependencies, configuration or secrets; index.ts: outside the editable paths'
    );
  });
});

describe('matchesAny', () => {
  it('should match a path by any of the patterns, and none by an empty list', () => {
    expect(matchesAny('src/a.spec.ts', ['**/*.spec.ts'])).toBe(true);
    expect(matchesAny('src/a.e2e-spec.ts', ['**/*.spec.ts'])).toBe(false);
    expect(matchesAny('src/a.ts', [])).toBe(false);
  });
});
