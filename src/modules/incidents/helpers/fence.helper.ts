/**
 * A text made safe to stand inside a fenced Markdown block: a fence in the text would close the block early, and what
 * follows would read as part of the prompt or the ticket instead of data
 *
 * @param {string} text
 *
 * @returns {string}
 */
export function withoutFences(text: string): string {
  return text.replaceAll('```', "'''").replaceAll('~~~', "'''");
}
