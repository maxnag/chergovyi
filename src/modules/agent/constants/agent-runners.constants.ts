/**
 * Injection token of the list of every runner. Decorators (`@Module`, `@Inject`) write it as the literal: an imported
 * constant inside a decorator argument may not be initialized yet
 *
 * @type {string}
 */
export const AGENT_RUNNERS = 'AGENT_RUNNERS';
