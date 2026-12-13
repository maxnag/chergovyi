import { fileURLToPath } from 'node:url';

/**
 * Root of the repository — `src/common/constants` or `dist/common/constants` is three levels below it. Relative paths
 * of the settings are read from here, whatever folder the process was started in
 *
 * @type {string}
 */
export const REPOSITORY_ROOT: string = fileURLToPath(new URL('../../../', import.meta.url));
