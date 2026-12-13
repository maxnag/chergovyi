/**
 * Fill `{{name}}` placeholders of a template
 *
 * @param {string} template
 * @param {Readonly<Record<string, string>>} values
 *
 * @throws {Error} When the template names a value that is not given
 *
 * @returns {string}
 */
export function renderTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_placeholder, name: string) => {
    const value = values[name];

    if (value === undefined) {
      throw new Error(`The template needs {{${name}}}`);
    }

    return value;
  });
}
