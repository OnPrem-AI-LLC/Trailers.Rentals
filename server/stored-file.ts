/**
 * How a private file is written down in the database.
 *
 * documents.url, rentals.agreement_url, rentals.signature_url,
 * checkin_photos.url and trailers.registration_url hold a reference,
 * "cld:<raw|image>/<format>/<public id>", not a link: nothing that leaks it can
 * open the file. Before 2026-12-22 they held public Cloudinary links, which are
 * still understood until the data fix has moved those files.
 */

export interface StoredFile {
  resourceType: "raw" | "image";
  /** Without a dot: pdf, html, jpg... Decides the Content-Type we answer with. */
  format: string;
  publicId: string;
  /** Set while the file is still public. */
  publicUrl?: string;
}

const REF = /^cld:(raw|image)\/([a-z0-9]+)\/(.+)$/;

export function storedFileRef(file: Omit<StoredFile, "publicUrl">): string {
  return `cld:${file.resourceType}/${file.format}/${file.publicId}`;
}

/**
 * Null when the value is neither a reference nor a public link into our own
 * Cloudinary account. `rawFormat` says what an old raw link holds, since those
 * carry no file extension.
 */
export function parseStoredFile(value: string, cloudName: string | undefined, rawFormat = "pdf"): StoredFile | null {
  const ref = value.match(REF);
  if (ref) return { resourceType: ref[1] as StoredFile["resourceType"], format: ref[2], publicId: ref[3] };

  const url = value.match(/^https?:\/\/res\.cloudinary\.com\/([^/]+)\/(image|raw)\/upload\/(?:v\d+\/)?([^?#]+)/);
  if (!url || !cloudName || url[1] !== cloudName) return null;
  const path = decodeURIComponent(url[3]);
  if (url[2] === "raw") return { resourceType: "raw", format: rawFormat, publicId: path, publicUrl: value };
  // An image's extension is its format, not part of its id.
  const image = path.match(/^(.+)\.(\w+)$/);
  if (!image) return null;
  return { resourceType: "image", format: image[2].toLowerCase(), publicId: image[1], publicUrl: value };
}

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

export function contentTypeOf(file: StoredFile): string {
  return CONTENT_TYPES[file.format] ?? "application/octet-stream";
}
