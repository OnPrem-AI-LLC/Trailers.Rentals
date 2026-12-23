/**
 * What the site-content API may read and write. The table also holds the site's
 * own records, such as which data fixes have run (server/data-fixes.ts): changing
 * one of those would skip a fix or run it a second time.
 *
 * Empty: no page has editable text today. Add a key here with the page that edits it.
 */
export const EDITABLE_CONTENT_KEYS: readonly string[] = [];

export function isEditableContentKey(key: string): boolean {
  return EDITABLE_CONTENT_KEYS.includes(key);
}
