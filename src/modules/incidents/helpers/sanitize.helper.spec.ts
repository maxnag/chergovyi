import { describe, expect, it } from 'vitest';

import { cutQueries, sanitize } from './sanitize.helper.js';

describe('cutQueries', () => {
  it('should cut the query string of absolute and relative addresses', () => {
    expect(cutQueries('GET https://shop.example/a?b=1&c=2 done')).toBe('GET https://shop.example/a?[query] done');
    expect(cutQueries('for /api/orders?status=paid&q=olena')).toBe('for /api/orders?[query]');
  });

  it('should leave a question without a value alone', () => {
    expect(cutQueries('Is it ready? Yes')).toBe('Is it ready? Yes');
    expect(cutQueries('a=b?c')).toBe('a=b?c');
  });
});

describe('sanitize', () => {
  it('should mask an e-mail address', () => {
    expect(sanitize('No user olena.koval@example.com found')).toBe('No user [email] found');
  });

  it('should cut query strings', () => {
    expect(sanitize('The API is not reachable for /api/orders?status=paid&q=olena')).toBe(
      'The API is not reachable for /api/orders?[query]'
    );
  });

  it('should mask bearer, basic and token values', () => {
    expect(sanitize('Authorization: Bearer abcdefgh12345678')).toBe('Authorization: Bearer [secret]');
    expect(sanitize('basic dXNlcjpwYXNzd29yZA==')).toBe('basic [secret]');
  });

  it('should mask a JWT', () => {
    expect(sanitize('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl')).toBe('jwt [token]');
  });

  it('should mask secret key=value pairs', () => {
    expect(sanitize('password=hunter2 api_key: "k-123" session=s1')).toBe('password=[secret] api_key: "[secret]" session=[secret]');
  });

  it('should mask the credentials of an address and keep its host', () => {
    expect(sanitize('connect postgres://admin:s3cret@db.example:5432/shop failed')).toBe(
      'connect postgres://[credentials]@db.example:5432/shop failed'
    );
  });

  it('should mask the credentials of an address without a dot after the @', () => {
    expect(sanitize('redis://worker:s3cret@cache:6379')).toBe('redis://[credentials]@cache:6379');
  });

  it('should mask a long token and keep a shorter word', () => {
    expect(sanitize(`key ${'a1'.repeat(20)} end`)).toBe('key [secret] end');
    expect(sanitize(`key ${'a'.repeat(39)} end`)).toBe(`key ${'a'.repeat(39)} end`);
  });

  it('should mask a phone number and keep short numbers and versions', () => {
    expect(sanitize('Call +380 44 123 45 67 now')).toBe('Call [phone] now');
    expect(sanitize('Order 42 of version 1.2.3')).toBe('Order 42 of version 1.2.3');
  });

  it('should clip at 4000 characters', () => {
    expect(sanitize('x '.repeat(2000))).toBe('x '.repeat(2000));
    expect(sanitize('x '.repeat(2001))).toBe(`${'x '.repeat(2000)}…`);
  });

  it('should keep a path of lowercase words, however long', () => {
    expect(sanitize('at apps/api/src/modules/notify/repositories/notification.repository.ts:137')).toBe(
      'at apps/api/src/modules/notify/repositories/notification.repository.ts:137'
    );
  });

  it('should mask a long token with slashes, a long lowercase word and a long path in camelCase', () => {
    expect(sanitize('key aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5b/C7dE9')).toBe('key [secret]');
    expect(sanitize('abcdefghijklmnopqrstuvwxyzabcdefghijklmnop')).toBe('[secret]');
    expect(sanitize('src/modules/notifyService/repositories/longFileNameForTesting.ts')).toBe('[secret].ts');
    expect(sanitize('cache/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa+b')).toBe('[secret]');
  });

  it('should leave an ordinary error alone', () => {
    expect(sanitize('TypeError: Cannot read properties of undefined')).toBe('TypeError: Cannot read properties of undefined');
  });
});
