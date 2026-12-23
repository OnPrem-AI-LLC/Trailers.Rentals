/**
 * Renters' documents, agreements, signatures, check-in photos and trailer
 * registrations. The browser only ever gets a link to /api/files/..., which
 * checks who is asking on every open and sends the bytes itself, so there is no
 * storage link to copy, forward or find in a history.
 */

import type { Express, Request, Response } from "express";
import type { CheckinPhoto, Document, Rental, Trailer, User } from "@shared/schema";
import { canSeeCompany, sessionUser } from "./auth";
import { fetchPrivateFile, parseStored } from "./cloudinary";
import { contentTypeOf } from "./stored-file";
import { renterMayOpen } from "@shared/rental-rules";
import { storage } from "./storage";

type FileKind = "document" | "agreement" | "signature" | "checkin" | "registration";

export function fileLink(kind: FileKind, id: string): string {
  return `/api/files/${kind}/${id}`;
}

// ── What the API returns: the stored reference is swapped for a link ───────

export function presentDocument(doc: Document): Document {
  return { ...doc, url: fileLink("document", doc.id) };
}

export function presentPhoto(photo: CheckinPhoto): CheckinPhoto {
  return { ...photo, url: fileLink("checkin", photo.id) };
}

export function presentTrailer<T extends Pick<Trailer, "id" | "registrationUrl">>(trailer: T): T {
  return { ...trailer, registrationUrl: trailer.registrationUrl && fileLink("registration", trailer.id) };
}

export function presentRental(rental: Rental): Rental {
  return {
    ...rental,
    agreementUrl: rental.agreementUrl && fileLink("agreement", rental.id),
    signatureUrl: rental.signatureUrl && fileLink("signature", rental.id),
  };
}

/**
 * The pickup and return codes are printed as QR codes at the yard, so scanning
 * one says that somebody is there. With the return code a renter can only report
 * the return, never close the rental. The cancellation reason is an internal note.
 */
export function presentRentalToRenter(rental: Rental): Rental {
  return { ...presentRental(rental), pickupToken: null, returnToken: null, stripeDepositIntentId: null, reserveIntentId: null, cancelReason: null, archivedAt: null };
}

/**
 * Whether this user may open a document: an admin any, a renter with a
 * confirmed email their own company's, except the internal ones.
 */
export function canOpenDocument(user: User, doc: Pick<Document, "companyId" | "isAdminOnly" | "type" | "rentalId">): boolean {
  return canSeeCompany(user, doc.companyId) && (user.role === "admin" || renterMayOpen(doc));
}

// ── The link itself ────────────────────────────────────────────────────────

/** An earlier signed agreement kept with its rental is a web page. Every other old raw document is a PDF. */
export function documentRawFormat(doc: Pick<Document, "type" | "rentalId">): string | undefined {
  return doc.type === "agreement" && doc.rentalId ? "html" : undefined;
}

interface Found {
  stored: string;
  fileName: string;
  /** What an old raw link holds; see parseStoredFile. */
  rawFormat?: string;
}

/** The file, if it exists and this user may open it. */
async function findFile(kind: string, id: string, user: User): Promise<Found | null> {
  const isAdmin = user.role === "admin";
  switch (kind) {
    case "document": {
      const doc = await storage.getDocument(id);
      if (!doc || !canOpenDocument(user, doc)) return null;
      return { stored: doc.url, fileName: doc.fileName, rawFormat: documentRawFormat(doc) };
    }
    case "agreement":
    case "signature": {
      const rental = await storage.getRental(id);
      const stored = kind === "agreement" ? rental?.agreementUrl : rental?.signatureUrl;
      if (!rental || !stored || !canSeeCompany(user, rental.companyId)) return null;
      return { stored, fileName: `${kind}-${id.slice(-8)}`, rawFormat: "html" };
    }
    case "checkin": {
      const photo = await storage.getCheckinPhoto(id);
      const rental = photo && await storage.getRental(photo.rentalId);
      if (!photo || !rental || !canSeeCompany(user, rental.companyId)) return null;
      return { stored: photo.url, fileName: `check-in-${id.slice(-8)}` };
    }
    case "registration": {
      const trailer = await storage.getTrailer(id);
      if (!trailer?.registrationUrl) return null;
      if (!isAdmin) {
        const rentals = user.companyId && user.emailVerifiedAt ? await storage.listRentals(user.companyId) : [];
        if (!rentals.some((r) => r.trailerId === id && ["active", "active_in_use"].includes(r.status))) return null;
      }
      return { stored: trailer.registrationUrl, fileName: `registration-${trailer.unitNumber ?? id.slice(-8)}` };
    }
    default:
      return null;
  }
}

export function registerPrivateFileRoutes(app: Express): void {
  // ?download=1 saves the file instead of showing it.
  app.get("/api/files/:kind/:id", async (req: Request, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const user = await sessionUser(req, res);
      if (!user) {
        // Opened from an email or a copied link: sign in, then come back.
        if (req.headers.accept?.includes("text/html")) return res.redirect(`/login?redirect=${encodeURIComponent(req.path)}`);
        return res.status(401).json({ message: "Unauthorized" });
      }
      const found = await findFile(req.params.kind, req.params.id, user);
      if (!found) return res.status(404).json({ message: "File not found" });

      const file = parseStored(found.stored, found.rawFormat);
      if (!file) {
        // A registration can be a link an admin set to a document kept elsewhere.
        if (/^https?:\/\//.test(found.stored)) return res.redirect(found.stored);
        return res.status(404).json({ message: "File not found" });
      }

      const body = await fetchPrivateFile(file);
      const name = `${found.fileName.replace(/\.[^.]*$/, "")}.${file.format}`;
      res.set({
        "Content-Type": contentTypeOf(file),
        "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="${name.replace(/[^\w. -]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
        "X-Content-Type-Options": "nosniff",
      });
      // The agreement is a page served from our own address, so it may show its
      // text and signature and do nothing else. A PDF needs the browser's own
      // viewer, which the site-wide policy (object-src 'none') can block.
      if (file.format === "html") {
        res.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      } else if (file.format === "pdf") {
        res.removeHeader("Content-Security-Policy");
      }
      return res.send(body);
    } catch (err: unknown) {
      console.error(`[files] could not serve ${req.params.kind} ${req.params.id}:`, err);
      return res.status(502).json({ message: "The file could not be opened. Please try again." });
    }
  });
}
