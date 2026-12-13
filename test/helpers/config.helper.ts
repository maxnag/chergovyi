/**
 * An implementation of `ConfigService.get` that answers by key from fixed values and gives nothing for any other key
 *
 * @param {Readonly<Record<string, unknown>>} values
 *
 * @returns {(key: string) => unknown}
 */
export function configByKey(values: Readonly<Record<string, unknown>>): (key: string) => unknown {
  return (key: string) => values[key];
}
