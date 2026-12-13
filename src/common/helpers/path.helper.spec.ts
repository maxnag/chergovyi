import { homedir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { REPOSITORY_ROOT } from '../constants/paths.constants.js';
import { resolveSettingPath } from './path.helper.js';

describe('resolveSettingPath', () => {
  it('should expand the home folder', () => {
    expect(resolveSettingPath('~')).toBe(homedir());
    expect(resolveSettingPath('~/logs/api.log')).toBe(join(homedir(), 'logs', 'api.log'));
  });

  it('should keep an absolute path', () => {
    expect(resolveSettingPath('/srv/shop')).toBe('/srv/shop');
  });

  it('should take a relative path from the root of the repository', () => {
    expect(resolveSettingPath('state')).toBe(join(REPOSITORY_ROOT, 'state'));
    expect(resolveSettingPath('~other')).toBe(join(REPOSITORY_ROOT, '~other'));
  });
});
