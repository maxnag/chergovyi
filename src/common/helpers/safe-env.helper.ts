/**
 * Variables of the machine a child process keeps: what Claude Code, git, Node.js and Docker need to start. Nothing
 * else of the shell reaches it, so a token exported there stays out of reach of the agent and of the code it wrote
 *
 * @type {readonly string[]}
 */
const MACHINE_VARIABLES: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TERM',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS'
];

/**
 * Variable of the SSH agent: only `git fetch` of a target over SSH gets it
 *
 * @type {string}
 */
export const SSH_AGENT_VARIABLE = 'SSH_AUTH_SOCK';

/**
 * Environment of a child process: only the variables of the machine, and the extra names asked for when they are set.
 * `process.env` is read here on purpose: a child process needs `PATH` and `HOME`, which the configuration does not
 * hold
 *
 * @param {readonly string[]} extra Names of the machine's variables to keep besides the usual ones
 *
 * @returns {NodeJS.ProcessEnv}
 */
export function safeEnvironment(extra: readonly string[] = []): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [...MACHINE_VARIABLES, ...extra].flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))
  );
}
