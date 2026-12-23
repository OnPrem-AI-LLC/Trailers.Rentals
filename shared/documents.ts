// The files a renter gives us: what each is called, which are required, who may
// remove one, and what a file picker may offer. Used by the application form, the dashboard,
// the admin pages, the server and the emails.

export const DOC_LABELS: Record<string, string> = {
  coi: "Certificate of Insurance",
  certificate_of_authority: "Certificate of Authority",
  drivers_license: "Driver's License",
  registration: "Vehicle Registration",
  agreement: "Rental Agreement",
  signature: "Signature",
};

export function docLabel(type: string): string {
  return DOC_LABELS[type] ?? type.replace(/_/g, " ");
}

/** The certificates an applicant may attach to the application. Which of them are needed: requiredDocs. */
export const CERTIFICATES = ["coi", "certificate_of_authority"] as const;
export type Certificate = (typeof CERTIFICATES)[number];

type Carrier = { mcNumber?: string | null };

/** "N/A", "none" and "0" are ways to leave the field empty. */
export function hasMcNumber(mcNumber: string | null | undefined): boolean {
  return /[1-9]/.test(mcNumber ?? "");
}

/** Needed before pickup. Only a for-hire carrier, one with an MC number, has a certificate of authority. */
export function requiredDocs({ mcNumber }: Carrier): Certificate[] {
  return CERTIFICATES.filter((t) => t !== "certificate_of_authority" || hasMcNumber(mcNumber));
}

export function missingDocs(types: Iterable<string>, carrier: Carrier): Certificate[] {
  const have = new Set(types);
  return requiredDocs(carrier).filter((t) => !have.has(t));
}

/** A renter may remove a file until staff have reviewed it. After that a new version goes beside it. */
export function renterMayDelete(doc: { isAdminOnly: boolean; rentalId: string | null; reviewedAt: Date | string | null }): boolean {
  return !doc.isAdminOnly && !doc.rentalId && !doc.reviewedAt;
}

/** "Certificate of Insurance and Certificate of Authority" */
export function docList(types: readonly string[]): string {
  return types.map(docLabel).join(" and ");
}

export const DOC_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif";
export const DOC_MAX_BYTES = 20 * 1024 * 1024;
