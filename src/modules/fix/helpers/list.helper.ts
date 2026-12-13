/**
 * Paths or patterns as a list for a prompt: each in backticks, `—` when there is none
 *
 * @param {readonly string[]} items
 *
 * @returns {string}
 */
export function listOf(items: readonly string[]): string {
  return items.length > 0 ? items.map(item => `\`${item.replaceAll('`', "'")}\``).join(', ') : '—';
}
