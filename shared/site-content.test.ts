// npx tsx --test shared/site-content.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { EDITABLE_CONTENT_KEYS, isEditableContentKey } from "./site-content";

test("the site's own records are never editable", () => {
  for (const key of ["datafix:2026-12-22-private-files", "datafix:2026-12-22-private-files:undo", "datafix:2026-12-22-first-start", "__proto__", "constructor", "anything", ""]) {
    assert.equal(isEditableContentKey(key), false, key);
  }
  assert.ok(!EDITABLE_CONTENT_KEYS.some((key) => key.startsWith("datafix:")));
});
