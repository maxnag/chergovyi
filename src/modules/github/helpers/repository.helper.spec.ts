import { describe, expect, it } from 'vitest';

import { repositoryOf } from './repository.helper.js';

describe('repositoryOf', () => {
  it('should read the owner and the name from every address form of github.com', () => {
    for (const origin of [
      'git@github.com:acme/shop.git',
      'git@github.com:acme/shop',
      'ssh://git@github.com/acme/shop.git',
      'ssh://git@github.com:22/acme/shop.git',
      'https://github.com/acme/shop.git',
      'https://github.com/acme/shop',
      'https://ci@github.com/acme/shop.git'
    ]) {
      expect(repositoryOf(origin)).toEqual({ owner: 'acme', repo: 'shop' });
    }
  });

  it('should keep dots, hyphens and underscores of a name and drop only the ending .git', () => {
    expect(repositoryOf('git@github.com:acme-co/shop.web_v2.git')).toEqual({ owner: 'acme-co', repo: 'shop.web_v2' });
  });

  it('should ignore the line break git prints after the address', () => {
    expect(repositoryOf('git@github.com:acme/shop.git\n')).toEqual({ owner: 'acme', repo: 'shop' });
  });

  it('should refuse another host, a look-alike host and a path that is not owner/name', () => {
    for (const origin of [
      'git@gitlab.example:acme/shop.git',
      'https://github.com.example/acme/shop.git',
      'https://github.com/acme',
      'https://github.com/acme/shop/tree/main',
      '/srv/mirrors/shop.git'
    ]) {
      expect(() => repositoryOf(origin)).toThrow('origin is not a repository on github.com');
    }
  });
});
