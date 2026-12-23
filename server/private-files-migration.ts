/**
 * One-time move of files uploaded before 2026-12-22, which anyone with the link
 * could open. Run from data-fixes.ts. Every step can be repeated: a run that
 * stops half way leaves each file either as it was or already moved, and old
 * links keep working through /api/files until their file has been moved.
 */

import { eq } from "drizzle-orm";
import { checkinPhotos, documents, rentals, trailers } from "@shared/schema";
import { db } from "./db";
import { destroyFile, fetchPrivateFile, isCloudinaryConfigured, movePublicFile, parseStored, uploadPrivateHtml } from "./cloudinary";

const SIGNATURE_IMG = /(<img src=")https?:\/\/res\.cloudinary\.com\/[^"]+(" alt="Signature")/;
const MIGRATED_AGREEMENTS = "migrated/agreements";

export async function migratePrivateFiles(): Promise<Record<string, unknown>> {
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

  /** Returns the new reference, or null when there was nothing to move. */
  const move = async (folder: string, id: string, stored: string | null, save: (ref: string) => Promise<unknown>, rawFormat?: string) => {
    const file = stored ? parseStored(stored, rawFormat) : null;
    if (!file?.publicUrl) return null;
    if (!isCloudinaryConfigured()) throw new Error("Cloudinary is not configured");
    const ref = await movePublicFile(file, `${folder}/${id}`);
    if (!ref) {
      missing.push(`${folder}/${id}`);
      return null;
    }
    await save(ref);
    moved[folder] = (moved[folder] ?? 0) + 1;
    return ref;
  };

  for (const d of await db.select({ id: documents.id, url: documents.url }).from(documents)) {
    await attempt(`document ${d.id}`, async () => {
      await move("migrated/documents", d.id, d.url, (url) => db.update(documents).set({ url }).where(eq(documents.id, d.id)));
    });
  }

  for (const p of await db.select({ id: checkinPhotos.id, url: checkinPhotos.url }).from(checkinPhotos)) {
    await attempt(`check-in photo ${p.id}`, async () => {
      await move("migrated/checkin", p.id, p.url, (url) => db.update(checkinPhotos).set({ url }).where(eq(checkinPhotos.id, p.id)));
    });
  }

  for (const t of await db.select({ id: trailers.id, registrationUrl: trailers.registrationUrl }).from(trailers)) {
    await attempt(`registration ${t.id}`, async () => {
      await move("migrated/registrations", t.id, t.registrationUrl, (registrationUrl) => db.update(trailers).set({ registrationUrl }).where(eq(trailers.id, t.id)));
    });
  }

  for (const r of await db.select({ id: rentals.id, agreementUrl: rentals.agreementUrl, signatureUrl: rentals.signatureUrl }).from(rentals)) {
    await attempt(`agreement ${r.id}`, async () => {
      const save = (values: { agreementUrl?: string; signatureUrl?: string }) => db.update(rentals).set(values).where(eq(rentals.id, r.id));
      const signature = await move("migrated/signatures", r.id, r.signatureUrl, (signatureUrl) => save({ signatureUrl })) ?? r.signatureUrl;
      const agreement = await move(MIGRATED_AGREEMENTS, r.id, r.agreementUrl, (agreementUrl) => save({ agreementUrl }), "html") ?? r.agreementUrl;

      // The signed page shows the signature by its old public link, which is
      // dead now. Put the image itself in the page; nothing else changes.
      const page = agreement ? parseStored(agreement) : null;
      const image = signature ? parseStored(signature) : null;
      if (!page?.publicId.startsWith(`${MIGRATED_AGREEMENTS}/`) || !image || image.publicUrl) return;
      const html = (await fetchPrivateFile(page)).toString("utf8");
      if (!SIGNATURE_IMG.test(html)) return;
      const png = (await fetchPrivateFile(image)).toString("base64");
      await save({ agreementUrl: await uploadPrivateHtml(html.replace(SIGNATURE_IMG, `$1data:image/${image.format};base64,${png}$2`), "agreements") });
      await destroyFile(page);
    });
  }

  // Thrown, so the fix is not recorded as done and runs again on the next start.
  if (failed.length) throw new Error(`could not make these files private: ${failed.join(", ")}`);
  return { moved, missing };
}
