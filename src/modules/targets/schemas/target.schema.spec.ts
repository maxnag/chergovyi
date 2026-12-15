import { describe, expect, it } from 'vitest';

import { targetSchema } from './target.schema.js';

/**
 * A fictional target as the owner writes it
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const TARGET: Readonly<Record<string, unknown>> = {
  name: 'shop',
  repositoryPath: '~/projects/shop',
  loki: { address: { url: 'http://127.0.0.1:3100' }, selector: '{service_name="api"}' },
  health: { address: { url: 'http://127.0.0.1:3000' } },
  youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } }
};

/**
 * Fix settings of the fictional target
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const FIX: Readonly<Record<string, unknown>> = {
  editablePaths: ['src/**'],
  install: [
    ['tool', 'install'],
    ['tool', 'build']
  ],
  checks: [['tool', 'check']],
  testPaths: ['**/*.spec.ts'],
  testCommand: ['tool', 'test', '{files}']
};

describe('targetSchema', () => {
  it('should fill the defaults of a fix and the stages it sets', () => {
    const target = targetSchema.parse({ ...TARGET, fix: FIX });

    expect(target.fix).toMatchObject({
      baseBranch: 'main',
      ownerPaths: [],
      conventionFiles: [],
      regressionTest: 'required',
      install: [
        ['tool', 'install'],
        ['tool', 'build']
      ]
    });
    expect(target.youTrack.stage).toMatchObject({ develop: 'Develop', review: 'Review' });
  });

  it('should publish no pull request without fix.pullRequest, and open none as a draft by default', () => {
    expect(targetSchema.parse({ ...TARGET, fix: FIX }).fix?.pullRequest).toBeUndefined();
    expect(targetSchema.parse({ ...TARGET, fix: { ...FIX, pullRequest: {} } }).fix?.pullRequest).toEqual({ draft: false });
    expect(targetSchema.parse({ ...TARGET, fix: { ...FIX, pullRequest: { draft: true } } }).fix?.pullRequest).toEqual({ draft: true });
  });

  it('should refuse an unknown key of fix.pullRequest, and pullRequest outside fix', () => {
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, pullRequest: { autoMerge: true } } })).toThrow();
    expect(() => targetSchema.parse({ ...TARGET, fix: FIX, pullRequest: {} })).toThrow('Unrecognized key');
  });

  it('should take a target without a fix, as before', () => {
    expect(
      targetSchema.parse({ ...TARGET, youTrack: { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3' } } }).fix
    ).toBeUndefined();
  });

  it('should require the needs-owner tag with a fix', () => {
    const youTrack = { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3' } };

    expect(() => targetSchema.parse({ ...TARGET, youTrack, fix: FIX })).toThrow('youTrack.tags.needsOwner is required when fix is set');
  });

  it('should take the tag of a rollback and refuse an unknown tag', () => {
    const tags = { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' };

    expect(
      targetSchema.parse({ ...TARGET, youTrack: { project: 'SHOP', tags: { ...tags, rolledBack: '6-5' } } }).youTrack.tags.rolledBack
    ).toBe('6-5');
    expect(() => targetSchema.parse({ ...TARGET, youTrack: { project: 'SHOP', tags: { ...tags, 'rolled-back': '6-5' } } })).toThrow();
  });

  it('should refuse a test command without the place of the spec files', () => {
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, testCommand: ['tool', 'test'] } })).toThrow(
      'testCommand needs the argument {files}'
    );
  });

  it('should refuse a fix with no editable path, no check, a single install command or an unknown rule of tests', () => {
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, editablePaths: [] } })).toThrow();
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, checks: [] } })).toThrow();
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, install: ['tool', 'install'] } })).toThrow();
    expect(() => targetSchema.parse({ ...TARGET, fix: { ...FIX, regressionTest: 'sometimes' } })).toThrow();
  });
});
