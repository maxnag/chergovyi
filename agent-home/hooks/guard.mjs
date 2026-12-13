import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * PreToolUse hook of the on-call agent: the second wall behind its permissions. The agent reads untrusted log text,
 * so whatever its permissions allow, this hook refuses any write, any read outside the repository of the target, any
 * file of secrets, any shell command but reading git history, and any MCP tool the watcher did not grant. Exit code 2
 * refuses the call and shows the reason to the agent.
 *
 * The watcher sets CHERGOVYI_REPOSITORY (the repository the agent may read) and CHERGOVYI_ALLOWED_MCP (prefixes of the MCP
 * tools it may call, separated by commas).
 */

/**
 * Exit code that refuses a tool call
 *
 * @type {number}
 */
const REFUSE = 2;

/**
 * Tools that write
 *
 * @type {ReadonlySet<string>}
 */
const WRITING_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);

/**
 * Tools that read files
 *
 * @type {ReadonlySet<string>}
 */
const READING_TOOLS = new Set(['Read', 'Glob', 'Grep']);

/**
 * MCP tools every run may call
 *
 * @type {readonly string[]}
 */
const BASE_MCP = ['mcp__loki__'];

/**
 * The only shell commands: reading the history of the repository
 *
 * @type {RegExp}
 */
const ALLOWED_SHELL = /^git\s+(log|show|blame)(\s|$)/;

/**
 * Parts of a shell command that are refused anywhere in it: chaining and redirection, options of git that write a
 * file, run a program or leave the repository, and files of secrets
 *
 * @type {readonly RegExp[]}
 */
const REFUSED_SHELL = [
  /[;&|`\n]|\$\(|>|</,
  /(^|\s)(--output|--ext-diff|--textconv|--no-index|--exec|--upload-pack|--git-dir|--work-tree|-c|-C|-O)(\s|=|$)/,
  /\.env\b/
];

/**
 * The folder the agent may read, resolved through links; undefined when it is unknown
 *
 * @param {string | undefined} cwd
 *
 * @returns {string | undefined}
 */
function rootOf(cwd) {
  const folder = process.env.CHERGOVYI_REPOSITORY || cwd;

  try {
    return folder ? realpathSync(folder) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A path with its links resolved; for a path that does not exist, the nearest folder above it that exists is resolved
 * and the rest is added to it, so a missing file is judged by where it would be
 *
 * @param {string} full
 *
 * @returns {string}
 */
function realOf(full) {
  const rest = [];
  let current = full;

  for (;;) {
    try {
      return join(realpathSync(current), ...rest);
    } catch {
      const parent = dirname(current);

      if (parent === current) {
        return full;
      }

      rest.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * Whether a path lies inside the root, after links are resolved
 *
 * @param {string} root
 * @param {string} path
 *
 * @returns {boolean}
 */
function isInside(root, path) {
  const inside = relative(root, realOf(resolve(root, path)));

  return inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside));
}

/**
 * Whether a glob pattern may reach outside the folder it searches
 *
 * @param {unknown} pattern
 *
 * @returns {boolean}
 */
function isEscapingPattern(pattern) {
  if (typeof pattern !== 'string') {
    return false;
  }

  return isAbsolute(pattern) || pattern.startsWith('~') || pattern.split(/[\\/]/).includes('..');
}

/**
 * Whether a path is a file of secrets: `.env` or `.env.<name>`, but not `.env.example`
 *
 * @param {unknown} path
 *
 * @returns {boolean}
 */
function isSecretFile(path) {
  if (typeof path !== 'string' || path === '') {
    return false;
  }

  const name = basename(path);

  return (name === '.env' || name.startsWith('.env.')) && name !== '.env.example';
}

/**
 * Why a file tool is refused, or nothing when it may run
 *
 * @param {Record<string, unknown>} input
 * @param {string | undefined} root
 *
 * @returns {string | undefined}
 */
function readingRefusalOf(input, root) {
  if (!root) {
    return 'the repository of the target is unknown';
  }

  const paths = [input.file_path, input.path].filter(path => typeof path === 'string' && path !== '');

  if (paths.some(path => !isInside(root, path)) || [input.pattern, input.glob].some(isEscapingPattern)) {
    return 'only files inside the repository of the target are read';
  }

  if ([...paths, input.glob, input.pattern].some(isSecretFile) || String(input.glob ?? '').includes('.env')) {
    return 'files of secrets are never read';
  }

  return undefined;
}

/**
 * Why a call is refused, or nothing when it may run
 *
 * @param {string} tool
 * @param {Record<string, unknown>} input
 * @param {string | undefined} root
 *
 * @returns {string | undefined}
 */
function refusalOf(tool, input, root) {
  if (WRITING_TOOLS.has(tool)) {
    return 'the on-call agent does not write files';
  }

  if (READING_TOOLS.has(tool)) {
    return readingRefusalOf(input, root);
  }

  if (tool === 'Bash') {
    const command = String(input.command ?? '').trim();

    return ALLOWED_SHELL.test(command) && !REFUSED_SHELL.some(pattern => pattern.test(command))
      ? undefined
      : 'only `git log`, `git show` and `git blame` without options that write, run or leave the repository';
  }

  if (tool.startsWith('mcp__')) {
    const granted = [...BASE_MCP, ...(process.env.CHERGOVYI_ALLOWED_MCP ?? '').split(',').filter(Boolean)];

    return granted.some(prefix => (prefix.endsWith('__') ? tool.startsWith(prefix) : tool === prefix))
      ? undefined
      : 'this MCP tool is not granted to the on-call agent';
  }

  return undefined;
}

let text = '';

for await (const chunk of process.stdin) {
  text += chunk;
}

const event = JSON.parse(text || '{}');
const refusal = refusalOf(String(event.tool_name ?? ''), event.tool_input ?? {}, rootOf(event.cwd));

if (refusal) {
  process.stderr.write(`Refused: ${refusal}\n`);
  process.exit(REFUSE);
}
