import vitestPlugin from '@vitest/eslint-plugin';

import { within } from './files.mjs';

/**
 * Add after `base`.
 *
 * @param {{ dir?: string }} [options] folder of the part tested with Vitest
 *
 * @returns {import('eslint').Linter.Config[]}
 */
export default function vitest({ dir = '.' } = {}) {
  return [{ ...vitestPlugin.configs.recommended, files: within(dir, ['**/*.{spec,test}.{ts,tsx}', '**/*.e2e-spec.ts']) }];
}
