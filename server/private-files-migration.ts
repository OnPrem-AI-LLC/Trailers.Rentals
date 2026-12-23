/**
 * One-time move of files uploaded before 2026-12-22, which anyone with the link
 * could open. Run by runPrivateFilesMigration in data-fixes.ts, in the
 * background and only when MIGRATE_PRIVATE_FILES=true, because the code before
 * that date cannot open a moved file. Every step can be repeated: a run that
 * stops half way leaves each file either as it was or already moved, and old
 * links keep working through /api/files until their file has been moved.
 *
 * UNDO_KEY in site_content lists every change as { from, to }, oldest first. To
 * go back: for each entry, newest first, put `from` back wherever the database
 * has `to`, and where `from` is a public link rename the file in Cloudinary to
 * the public id in that link, with type "upload".
 */

import { and, eq, isNotNull } from "drizzle-orm";
import { checkinPhotos, documents, rentals, trailers } from "@shared/schema";
import { db } from "./db";
import { fetchPrivateFile, isCloudinaryConfigured, movePublicFile, parseStored, uploadPrivateHtml } from "./cloudinary";
import { documentRawFormat } from "./private-files";
import { storage } from "./storage";

const PUBLIC_LINK = /^https?:\/\/res\.cloudinary\.com\//;
const SIGNATURE_IMG = /(<img src=")(https?:\/\/res\.cloudinary\.com\/[^"]+)(" alt="Signature")/;
const MIGRATED = "migrated/";
/** Not in shared/site-content.ts, so /api/site-content neither shows nor changes it. */
const UNDO_KEY = "datafix:2026-12-22-private-files:undo";

type Change = { from: string; to: string };

/**
 * By value, not by row: this runs while the site is in use, and an agreement can
 * be signed again, or its earlier copy filed under documents, at any moment.
 */
async function replaceStored({ from, to }: Change): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(documents).set({ url: to }).where(eq(documents.url, from));
    await tx.update(checkinPhotos).set({ url: to }).where(eq(checkinPhotos.url, from));
    await tx.update(trailers).set({ registrationUrl: to }).where(eq(trailers.registrationUrl, from));
    await tx.update(rentals).set({ agreementUrl: to }).where(eq(rentals.agreementUrl, from));
    await tx.update(rentals).set({ signatureUrl: to }).where(eq(rentals.signatureUrl, from));
  });
}

export async function migratePrivateFiles(): Promise<Record<string, unknown>> {
  const docs = await db.select({ id: documents.id, url: documents.url, type: documents.type, rentalId: documents.rentalId }).from(documents);
  const photos = await db.select({ id: checkinPhotos.id, url: checkinPhotos.url }).from(checkinPhotos);
  const units = await db.select({ id: trailers.id, url: trailers.registrationUrl }).from(trailers);
  const signed = await db.select({ id: rentals.id, agreementUrl: rentals.agreementUrl, signatureUrl: rentals.signatureUrl }).from(rentals);

  const stored = [...docs, ...photos, ...units].map((r) => r.url).concat(signed.flatMap((r) => [r.agreementUrl, r.signatureUrl]));
  if (stored.some((url) => url && PUBLIC_LINK.test(url)) && !isCloudinaryConfigured()) {
    throw new Error("there are public files to move, but Cloudinary is not configured");
  }

  const undo: Change[] = JSON.parse((await storage.getSiteContent(UNDO_KEY)) ?? "[]");
  const moved: Record<string, number> = {};
  const missing: string[] = [];
  const failed: string[] = [];

  const attempt = async (what: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (err) {
      console.error(`[datafix] private files: ${what}:`, err);
      failed.push(what);
    }
  };

  // Written down first: a run that dies in between leaves an entry that changes nothing.
  const save = async (change: Change) => {
    undo.push(change);
    await storage.setSiteContent(UNDO_KEY, JSON.stringify(undo));
    await replaceStored(change);
  };

  /** Returns the new reference, or null when there was nothing to move. */
  const move = async (folder: string, id: string, from: string | null, rawFormat?: string) => {
    if (!from || !PUBLIC_LINK.test(from)) return null;
    const file = parseStored(from, rawFormat);
    // A wrong CLOUDINARY_CLOUD_NAME ends up here too.
    if (!file) throw new Error("this Cloudinary link does not belong to the configured account");
    const to = await movePublicFile(file, `${folder}/${id}`);
    if (!to) {
      missing.push(`${folder}/${id}`);
      return null;
    }
    await save({ from, to });
    moved[folder] = (moved[folder] ?? 0) + 1;
    return to;
  };

  for (const d of docs) await attempt(`document ${d.id}`, async () => { await move("migrated/documents", d.id, d.url, documentRawFormat(d)); });
  for (const p of photos) await attempt(`check-in photo ${p.id}`, async () => { await move("migrated/checkin", p.id, p.url); });
  for (const t of units) await attempt(`registration ${t.id}`, async () => { await move("migrated/registrations", t.id, t.url); });

  for (const r of signed) {
    await attempt(`signature ${r.id}`, async () => { await move("migrated/signatures", r.id, r.signatureUrl); });
    await attempt(`agreement ${r.id}`, async () => { await move("migrated/agreements", r.id, r.agreementUrl, "html"); });
  }

  // A signed page shows the signature by its old public link, which is dead
  // now. Put the image itself in a copy of the page; nothing else changes, and
  // the page as it was signed is kept in Cloudinary.
  const pages = [
    ...await db.select({ url: rentals.agreementUrl }).from(rentals).where(isNotNull(rentals.agreementUrl)),
    ...await db.select({ url: documents.url }).from(documents).where(and(eq(documents.type, "agreement"), isNotNull(documents.rentalId))),
  ];
  for (const { url } of pages) {
    const page = parseStored(url!);
    if (!page || page.publicUrl || page.format !== "html" || !page.publicId.startsWith(MIGRATED)) continue;
    await attempt(`signature inside ${page.publicId}`, async () => {
      const html = (await fetchPrivateFile(page)).toString("utf8");
      const link = html.match(SIGNATURE_IMG)?.[2];
      const image = link && parseStored(undo.find((c) => c.from === link)?.to ?? "");
      if (!image) return;
      const data = (await fetchPrivateFile(image)).toString("base64");
      const to = await uploadPrivateHtml(html.replace(SIGNATURE_IMG, `$1data:image/${image.format};base64,${data}$3`), "agreements");
      await save({ from: url!, to });
    });
  }

  // Thrown, so the fix is not recorded as done and runs again on the next start.
  if (failed.length) throw new Error(`could not make these files private: ${failed.join(", ")}`);
  return { moved, missing, undo: UNDO_KEY };
}
