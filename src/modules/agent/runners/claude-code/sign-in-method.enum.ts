/**
 * How Claude Code signs in to Claude
 */
export enum SignInMethodEnum {
  /** The owner's subscription, through the token of `claude setup-token` */
  SUBSCRIPTION = 'subscription',

  /** A key of the Claude API, paid apart from a subscription */
  API_KEY = 'api_key'
}
