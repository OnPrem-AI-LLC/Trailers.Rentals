/**
 * Where to go after signing in. `redirect` comes from the address bar, so only
 * a path on this site is followed, and never an admin page for a renter: that
 * page would send them back to sign in, forever.
 */
export function afterLoginPath(redirect: string | null, role: string): string {
  const home = role === "admin" ? "/admin" : "/dashboard";
  // Browsers read a backslash as a slash and drop control characters, so
  // either can turn a path into another site's address.
  if (!redirect || !/^\/(?!\/)[^\\\u0000-\u001f]*$/.test(redirect)) return home;
  const path = redirect.split(/[?#]/)[0].toLowerCase();
  if (path === "/login") return home;
  if (role !== "admin" && /^\/admin(\/|$)/.test(path)) return home;
  return redirect;
}
