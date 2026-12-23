/**
 * Where the header leaves out "Rent a trailer". Someone applying, signing,
 * paying, signing in or at work in their account has one thing to do on the
 * page; the bar offers help there instead of a button that leads away from it.
 */
const WORK_PAGES = /^\/(apply|applications|agreement|pickup|return|dashboard|admin|register|signup|login|forgot-password|reset-password|verify-email)(\/|$)/;

export function showsRentButton(path: string): boolean {
  return !WORK_PAGES.test(path);
}
