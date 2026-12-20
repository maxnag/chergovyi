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

  it('should watch no parts by default, and every service of compose once it is set', () => {
    expect(targetSchema.parse(TARGET)).toMatchObject({ parts: [] });
    expect(targetSchema.parse(TARGET).compose).toBeUndefined();
    expect(targetSchema.parse({ ...TARGET, compose: {} }).compose).toEqual({ exclude: [] });
  });

  it('should refuse parts with one name and a pattern that is not a regular expression', () => {
    const part = { name: 'web', command: ['tool'], pattern: '^web' };

    expect(() => targetSchema.parse({ ...TARGET, parts: [part, part] })).toThrow('names of parts repeat');
    expect(() => targetSchema.parse({ ...TARGET, parts: [{ ...part, pattern: '(' }] })).toThrow('not a regular expression');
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

  describe('deploy', () => {
    const youTrack = { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4', rolledBack: '6-5' } };
    const deploy = { stop: [['./service', 'stop']], start: [['./service', 'start']] };

    it('should fill the defaults of a deployment and the stage Staging', () => {
      const target = targetSchema.parse({ ...TARGET, youTrack, fix: { ...FIX, pullRequest: {} }, deploy });

      expect(target.deploy).toEqual({ ...deploy, install: [], tagPattern: String.raw`^v\d+\.\d+\.\d+$` });
      expect(target.youTrack.stage.staging).toBe('Staging');
      expect(targetSchema.parse(TARGET).deploy).toBeUndefined();
    });

    it('should deploy only merged fixes: deploy needs fix.pullRequest', () => {
      expect(() => targetSchema.parse({ ...TARGET, youTrack, fix: FIX, deploy })).toThrow(
        'fix.pullRequest is required when deploy is set: only a merged fix is deployed'
      );
      expect(() => targetSchema.parse({ ...TARGET, youTrack, deploy })).toThrow('fix.pullRequest is required when deploy is set');
    });

    it('should require the tag of a rollback with deploy', () => {
      const withoutRollbackTag = { project: 'SHOP', tags: { autofix: '6-1', codeBug: '6-2', unknown: '6-3', needsOwner: '6-4' } };

      expect(() => targetSchema.parse({ ...TARGET, youTrack: withoutRollbackTag, fix: { ...FIX, pullRequest: {} }, deploy })).toThrow(
        'youTrack.tags.rolledBack is required when deploy is set'
      );
    });

    it('should refuse a deployment without a stop or a start, a broken tag pattern or an unknown key', () => {
      const base = { ...TARGET, youTrack, fix: { ...FIX, pullRequest: {} } };

      expect(() => targetSchema.parse({ ...base, deploy: { start: deploy.start } })).toThrow();
      expect(() => targetSchema.parse({ ...base, deploy: { ...deploy, stop: [] } })).toThrow();
      expect(() => targetSchema.parse({ ...base, deploy: { ...deploy, tagPattern: '^v(' } })).toThrow(
        'tagPattern is not a regular expression'
      );
      expect(() => targetSchema.parse({ ...base, deploy: { ...deploy, restart: [['x']] } })).toThrow('Unrecognized key');
    });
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
