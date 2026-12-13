import { within } from './files.mjs';
import { numberCast, promiseConstructor, tooManyParams } from './restrictions.mjs';

const DECORATED = ':not(:has(> :has(> Decorator)))';

/**
 * Add after `base`. Handlers of controllers take as many decorated parameters as the route needs.
 *
 * @param {{ dir?: string }} [options] folder of the NestJS part inside the project
 *
 * @returns {import('eslint').Linter.Config[]}
 */
export default function nestjs({ dir = '.' } = {}) {
  const handlers = tooManyParams.map(rule => ({ ...rule, selector: `${rule.selector}${DECORATED}` }));

  return [
    {
      files: within(dir, ['**/controllers/**/*.ts', '**/*.controller.ts']),
      ignores: ['**/*.{spec,e2e-spec}.ts'],
      rules: { 'no-restricted-syntax': ['error', ...handlers, numberCast, promiseConstructor] }
    }
  ];
}
