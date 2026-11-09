/**
 * Query of `GET /auth/ftisu/callback`, where FTISU redirects the browser.
 *
 * An interface, not a validated class: the provider may append parameters this
 * service does not know, and the route must always redirect back to the
 * frontend instead of answering 400. `FtisuService.callback` checks each value,
 * so they are typed as the raw, unchecked query values they are.
 */
export interface FtisuCallbackQueryDto {
  code?: unknown;
  state?: unknown;
  iss?: unknown;
  error?: unknown;
}
