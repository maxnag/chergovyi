import { describe, expect, it } from 'vitest';

import { inertMarkdown } from './inert-markdown.helper.js';

describe('inertMarkdown', () => {
  it('should remove an image whose address carries data', () => {
    expect(inertMarkdown('See ![x](https://evil.example/p.png?d=data) here')).toBe('See [image removed] here');
  });

  it('should keep the link after an image and break its address', () => {
    expect(inertMarkdown('![x](https://a.example/i.png?d=1) and [docs](https://a.example/p)')).toBe(
      '[image removed] and [docs](https[:]//a.example/p)'
    );
  });

  it('should keep an unfinished image as text with a broken address', () => {
    expect(inertMarkdown('![x](https://a.example/i.png')).toBe('![x](https[:]//a.example/i.png');
  });

  it('should escape HTML', () => {
    expect(inertMarkdown('<img src=x onerror=alert(1)>')).toBe('\\<img src=x onerror=alert(1)\\>');
  });

  it('should mask like a log line', () => {
    expect(inertMarkdown('Write to olena@example.com')).toBe('Write to [email]');
  });

  it('should leave plain Markdown alone', () => {
    expect(inertMarkdown('**Bold** and `code`')).toBe('**Bold** and `code`');
  });
});
