/** The sign-in page, set to come back to the current page afterwards. */
export function loginPath(): string {
  return `/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`;
}
