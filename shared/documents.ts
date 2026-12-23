// The files a renter gives us: what each is called, which are required, and
// what a file picker may offer. Used by the application form, the dashboard,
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

/** Needed before pickup. An applicant may attach them to the application. */
export const REQUIRED_DOCS = ["coi", "certificate_of_authority"] as const;
export type RequiredDoc = (typeof REQUIRED_DOCS)[number];

export function missingDocs(types: Iterable<string>): RequiredDoc[] {
  const have = new Set(types);
  return REQUIRED_DOCS.filter((t) => !have.has(t));
}

/** "Certificate of Insurance and Certificate of Authority" */
export function docList(types: readonly string[]): string {
  return types.map(docLabel).join(" and ");
}

export const DOC_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.heic,.heif";
export const DOC_MAX_BYTES = 20 * 1024 * 1024;
