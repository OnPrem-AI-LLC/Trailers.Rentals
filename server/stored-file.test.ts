// npx tsx --test server/stored-file.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { contentTypeOf, parseStoredFile, storedFileRef } from "./stored-file";

const CLOUD = "demo";
const base = `https://res.cloudinary.com/${CLOUD}`;

test("a reference survives a round trip", () => {
  const file = { resourceType: "raw", format: "html", publicId: "agreements/abc123" } as const;
  assert.equal(storedFileRef(file), "cld:raw/html/agreements/abc123");
  assert.deepEqual(parseStoredFile(storedFileRef(file), CLOUD), file);
  assert.deepEqual(parseStoredFile(storedFileRef(file), undefined), file);
});

test("old public links are recognised", () => {
  const pdf = `${base}/raw/upload/v1700000000/documents/coi/abc`;
  assert.deepEqual(parseStoredFile(pdf, CLOUD), { resourceType: "raw", format: "pdf", publicId: "documents/coi/abc", publicUrl: pdf });
  const agreement = `${base}/raw/upload/v1/agreements/agreement_1`;
  assert.equal(parseStoredFile(agreement, CLOUD, "html")?.format, "html");
  const photo = `${base}/image/upload/v1/a%20b/c.d.JPG`;
  assert.deepEqual(parseStoredFile(photo, CLOUD), { resourceType: "image", format: "jpg", publicId: "a b/c.d", publicUrl: photo });
});

test("anything else is not ours", () => {
  for (const v of ["https://example.com/x.pdf", "https://res.cloudinary.com/other/image/upload/v1/x.jpg", `${base}/image/authenticated/s--x--/v1/x.jpg`, "/attached_assets/5213/1.jpg", ""]) {
    assert.equal(parseStoredFile(v, CLOUD), null, v);
  }
});

test("content types", () => {
  assert.equal(contentTypeOf({ resourceType: "raw", format: "pdf", publicId: "x" }), "application/pdf");
  assert.equal(contentTypeOf({ resourceType: "raw", format: "svg", publicId: "x" }), "application/octet-stream");
});
