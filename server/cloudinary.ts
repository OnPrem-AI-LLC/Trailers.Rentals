import { v2 as cloudinary } from "cloudinary";
import { randomBytes } from "crypto";
import { DOC_MAX_BYTES } from "@shared/documents";
import { parseStoredFile, storedFileRef, type StoredFile } from "./stored-file";

export function isCloudinaryConfigured(): boolean {
  return !!(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
}

if (isCloudinaryConfigured()) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10MB
const ALLOWED_IMAGE_SIGNATURES: Record<string, string> = {
  "ffd8ff": "image/jpeg",
  "89504e47": "image/png",
  "52494646": "image/webp", // RIFF header (WebP)
};

// HEIC/HEIF (iPhone default) carry an ISO-BMFF 'ftyp' box at bytes 4-8 with a
// brand code at bytes 8-12. We detect those explicitly rather than by a fixed
// 4-byte prefix.
const HEIF_BRANDS = new Set(["heic", "heix", "heif", "hevc", "mif1", "msf1"]);

function isHeif(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  if (buffer.subarray(4, 8).toString("ascii") !== "ftyp") return false;
  const brand = buffer.subarray(8, 12).toString("ascii");
  return HEIF_BRANDS.has(brand);
}

function detectMimeType(buffer: Buffer): string | null {
  const hex = buffer.subarray(0, 4).toString("hex");
  for (const [sig, mime] of Object.entries(ALLOWED_IMAGE_SIGNATURES)) {
    if (hex.startsWith(sig)) return mime;
  }
  if (isHeif(buffer)) return "image/heic";
  return null;
}

// PDF files start with the ASCII header "%PDF" (25 50 44 46).
function isPdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString("hex").startsWith("25504446");
}

/** A file the person can fix by choosing another; the message is for them. */
export class FileRejectedError extends Error {}

/** Public, for trailer listing photos only. Anything about a renter goes through uploadPrivate*. */
export async function uploadToCloudinary(
  buffer: Buffer,
  folder = "deluxe-trailers"
): Promise<string> {
  if (!isCloudinaryConfigured()) {
    throw new Error("Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.");
  }
  if (buffer.length > MAX_IMAGE_SIZE) {
    throw new FileRejectedError(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB). Maximum is 10MB.`);
  }
  if (!detectMimeType(buffer)) {
    throw new FileRejectedError("Unsupported file type. Only JPEG, PNG, and WebP images are allowed.");
  }

  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream({ folder, resource_type: "image" }, (error, result) => {
        if (error) return reject(error);
        if (!result) return reject(new Error("No result from Cloudinary"));
        resolve(result.secure_url);
      })
      .end(buffer);
  });
}

/**
 * Private files: "authenticated" in Cloudinary, so no link opens one without
 * our signature, under a name nobody can guess. Returns the reference to store
 * (server/stored-file.ts). Read back with fetchPrivateFile.
 */
async function uploadPrivate(buffer: Buffer, folder: string, resourceType: "raw" | "image", format: string): Promise<string> {
  if (!isCloudinaryConfigured()) {
    throw new Error("Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.");
  }
  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          type: "authenticated",
          resource_type: resourceType,
          public_id: `${folder}/${randomBytes(24).toString("hex")}`,
          // Most browsers cannot show an iPhone's HEIC, so it is stored as JPG.
          ...(format === "heic" ? { format: "jpg" } : {}),
        },
        (error, result) => {
          if (error) return reject(error);
          if (!result) return reject(new Error("No result from Cloudinary"));
          resolve(storedFileRef({
            resourceType,
            format: resourceType === "image" ? result.format : format,
            publicId: result.public_id,
          }));
        },
      )
      .end(buffer);
  });
}

/** A photo or signature about a renter. JPEG, PNG, WebP or HEIC, up to 10MB. */
export async function uploadPrivateImage(buffer: Buffer, folder: string): Promise<string> {
  if (buffer.length > MAX_IMAGE_SIZE) {
    throw new FileRejectedError(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB). Maximum is 10MB.`);
  }
  const mime = detectMimeType(buffer);
  if (!mime) throw new FileRejectedError("Unsupported file type. Only JPEG, PNG, WebP, and HEIC images are allowed.");
  return uploadPrivate(buffer, folder, "image", mime.replace("image/", ""));
}

/**
 * Upload a renter/admin DOCUMENT (COI, certificate of authority, driver's
 * license). Accepts PDF plus the same image types as photos, up to 20MB.
 * Every byte is header-validated, so a renamed executable (e.g. shell.php ->
 * coi.pdf) is rejected.
 */
export async function uploadPrivateDocument(buffer: Buffer, folder: string): Promise<string> {
  const format = documentFormat(buffer);
  return uploadPrivate(buffer, folder, format === "pdf" ? "raw" : "image", format);
}

/** What the file is, by its header. Throws FileRejectedError when it cannot be a document. */
export function documentFormat(buffer: Buffer): string {
  if (buffer.length > DOC_MAX_BYTES) {
    throw new FileRejectedError(`File too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB). Maximum is 20MB.`);
  }
  if (isPdf(buffer)) return "pdf";
  const mime = detectMimeType(buffer);
  if (!mime) throw new FileRejectedError("Unsupported file type. Only PDF, JPEG, PNG, WebP, and HEIC files are allowed.");
  return mime.replace("image/", "");
}

export async function uploadPrivateHtml(html: string, folder: string): Promise<string> {
  return uploadPrivate(Buffer.from(html, "utf8"), folder, "raw", "html");
}

export function isPng(buffer: Buffer): boolean {
  return detectMimeType(buffer) === "image/png";
}

export function parseStored(value: string, rawFormat?: string): StoredFile | null {
  return parseStoredFile(value, process.env.CLOUDINARY_CLOUD_NAME, rawFormat);
}

/** The file's bytes, over a link that works for one minute and never leaves this server. */
export async function fetchPrivateFile(file: StoredFile): Promise<Buffer> {
  const url = file.publicUrl ?? cloudinary.utils.private_download_url(
    file.publicId,
    file.resourceType === "image" ? file.format : "",
    { resource_type: file.resourceType, type: "authenticated", expires_at: Math.floor(Date.now() / 1000) + 60 },
  );
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Cloudinary answered ${res.status} for ${file.publicId}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Takes a stored reference or a public link. Never throws: the row is already gone. */
export async function deleteFromCloudinary(stored: string): Promise<void> {
  if (!isCloudinaryConfigured()) return;
  const file = parseStored(stored);
  if (!file) return; // e.g. a seed photo served from this repo
  try {
    // Cloudinary answers "not found" for a wrong name or type; it does not throw.
    const result = await destroyFile(file);
    if (result !== "ok") console.warn(`[cloudinary] ${file.resourceType} ${file.publicId} was not deleted: ${result}`);
  } catch (err) {
    console.error("[cloudinary] Failed to delete:", file.publicId, err instanceof Error ? err.message : err);
  }
}

export async function destroyFile(file: StoredFile): Promise<string> {
  const { result } = await cloudinary.uploader.destroy(file.publicId, {
    resource_type: file.resourceType,
    type: file.publicUrl ? "upload" : "authenticated",
    invalidate: true,
  }) as { result: string };
  return result;
}

/**
 * Make a public file private under a new name. Returns the reference to store,
 * or null when Cloudinary has the file under neither name. Safe to repeat: a
 * file moved by an earlier run that stopped before saving is found again.
 */
export async function movePublicFile(file: StoredFile, publicId: string): Promise<string | null> {
  const ref = storedFileRef({ ...file, publicId });
  const isNotFound = (err: unknown) => {
    const e = err as { http_code?: number; error?: { http_code?: number } };
    return (e.http_code ?? e.error?.http_code) === 404;
  };
  try {
    await cloudinary.uploader.rename(file.publicId, publicId, {
      resource_type: file.resourceType,
      type: "upload",
      to_type: "authenticated",
      invalidate: true,
    });
    return ref;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  try {
    await cloudinary.api.resource(publicId, { resource_type: file.resourceType, type: "authenticated" });
    return ref;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}
