import { fileURLToPath } from 'node:url';

/** Resolved here: a project that uses the package does not have to install the plugin itself. */
const SORT_IMPORTS = fileURLToPath(import.meta.resolve('@trivago/prettier-plugin-sort-imports'));

/**
 * A project adds its own groups: `{ ...base, importOrder: [...] }`.
 */
export default {
  arrowParens: 'avoid',
  bracketSameLine: true,
  endOfLine: 'lf',
  printWidth: 140,
  semi: true,
  singleQuote: true,
  tabWidth: 2,
  trailingComma: 'none',
  plugins: [SORT_IMPORTS],
  importOrder: ['^node:', '<THIRD_PARTY_MODULES>', '^[./]'],
  importOrderSeparation: true,
  importOrderSortSpecifiers: true,
  importOrderParserPlugins: ['typescript', 'decorators-legacy']
};
