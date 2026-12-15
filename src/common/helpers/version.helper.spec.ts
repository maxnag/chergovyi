import { describe, expect, it } from 'vitest';

import { compareVersions, versionOf } from './version.helper.js';

describe('versionOf', () => {
  it('should find the version in a tag and in a service_version', () => {
    expect(versionOf('v1.2.3')).toBe('1.2.3');
    expect(versionOf('api-v10.20.30')).toBe('10.20.30');
    expect(versionOf('0.42.2')).toBe('0.42.2');
    expect(versionOf('v2.0.0-rc.1')).toBe('2.0.0-rc.1');
  });

  it('should find nothing in a text without a version', () => {
    expect(versionOf(undefined)).toBeUndefined();
    expect(versionOf('')).toBeUndefined();
    expect(versionOf('latest')).toBeUndefined();
    expect(versionOf('v1.2')).toBeUndefined();
  });
});

describe('compareVersions', () => {
  it('should order by the numbers, not by the text', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.42.2', '0.42.10')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
  });

  it('should take equal versions as equal, with or without a v', () => {
    expect(compareVersions('1.2.3', 'v1.2.3')).toBe(0);
  });

  it('should put a pre-release before its release and order pre-releases by number', () => {
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-rc.10', '1.0.0-rc.9')).toBeGreaterThan(0);
  });

  it('should put a text without a version before any version', () => {
    expect(compareVersions('unknown', '0.0.1')).toBeLessThan(0);
    expect(compareVersions('0.0.1', 'unknown')).toBeGreaterThan(0);
    expect(compareVersions('unknown', 'other')).toBe(0);
  });
});
