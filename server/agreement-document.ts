/**
 * The signed copy of a rental agreement: the page that is stored when the renter
 * signs, and that the renter and the admin open later. Its clauses and payment
 * lines are the ones the signing page showed (shared/agreement.ts, shared/pricing.ts).
 */

import type { Company, Rental, Trailer } from "@shared/schema";
import { AGREEMENT_TERMS_VERSION, agreementClauses } from "@shared/agreement";
import { COMPANY, YARD } from "@shared/constants";
import { SERVICE_PLAN, agreementPaymentRows, formatCents, monthlyTotalCents, servicePlanCents, servicePlanSummary } from "@shared/pricing";
import { formatTypeLabel } from "@shared/trailer-format";

export interface SignedAgreement {
  /** Priced as signed (termsToSign). */
  rental: Rental;
  trailer: Trailer | null | undefined;
  company: Company | null | undefined;
  renterEmail: string;
  /** It changes a rental that is already active. */
  amendment: boolean;
  signedByName: string;
  signedAt: Date;
  /** The pickup time in words, at the yard's clock. */
  pickupText: string | undefined;
  signaturePng: Buffer;
  ipAddress: string | undefined;
}

// Prevents injection when renter-controlled values go into the document
const he = (s: string | null | undefined) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function signedAgreementHtml({ rental, trailer, company, renterEmail, amendment, signedByName, signedAt, pickupText, signaturePng, ipAddress }: SignedAgreement): string {
  // The server runs in UTC; the contract must state the yard's date and time.
  const signedAtStr = signedAt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: COMPANY.timeZone });
  const monthlyRateStr = `$${(rental.monthlyRate / 100).toLocaleString()}`;
  const planCents = servicePlanCents(rental);
  const planStr = formatCents(planCents);
  const totalStr = formatCents(monthlyTotalCents(rental));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Rental Agreement — Deluxe Logistics Inc.</title>
<style>
  body { font-family: Arial, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; color: #1a1a1a; }
  h1 { font-size: 22px; border-bottom: 2px solid #e63946; padding-bottom: 10px; }
  h2 { font-size: 16px; margin-top: 24px; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  td { padding: 8px 12px; border: 1px solid #ddd; font-size: 14px; }
  td:first-child { background: #f5f5f5; font-weight: bold; width: 35%; }
  .sig-block { border: 2px solid #1a1a1a; border-radius: 4px; padding: 16px; margin-top: 32px; }
  .sig-img { max-width: 300px; height: 80px; display: block; margin: 8px 0; background: #18181b; } /* the pad draws in white */
  .footer { margin-top: 40px; font-size: 12px; color: #666; border-top: 1px solid #ddd; padding-top: 16px; }
  .watermark { font-size: 11px; color: #999; text-align: center; margin-top: 20px; }
</style>
</head>
<body>
<h1>TRAILER RENTAL AGREEMENT</h1>
<p><strong>${COMPANY.name}</strong>, Lessor (owner)<br>Mailing address: ${COMPANY.fullAddress}<br>Pickup and return yard: ${YARD.fullAddress}, ${YARD.landmark}<br>${COMPANY.email}</p>

<h2>Rental Details</h2>
<table>
  <tr><td>Agreement ID</td><td>${he(rental.id)}</td></tr>
  <tr><td>Version</td><td>${rental.agreementVersion}${amendment ? " (replaces the earlier agreement for this rental)" : ""}</td></tr>
  <tr><td>Terms</td><td>${AGREEMENT_TERMS_VERSION}</td></tr>
  <tr><td>Date Signed</td><td>${he(signedAtStr)}</td></tr>
  <tr><td>Equipment Type</td><td>${he(trailer ? formatTypeLabel(trailer.type) : "Trailer")}</td></tr>
  ${trailer?.unitNumber ? `<tr><td>Unit Number</td><td>${he(trailer.unitNumber)}</td></tr>` : ""}
  <tr><td>VIN</td><td>${he(trailer?.vin ?? "N/A")}</td></tr>
  ${trailer?.make ? `<tr><td>Make / Model / Year</td><td>${he(trailer.make)}${trailer.model ? " " + he(trailer.model) : ""}${trailer.year ? " (" + he(trailer.year) + ")" : ""}</td></tr>` : ""}
  <tr><td>Monthly Rental Rate</td><td>${he(monthlyRateStr)}/month</td></tr>
  ${planCents > 0 ? `<tr><td>${he(SERVICE_PLAN.name)} (optional, selected)</td><td>${he(planStr)}/month. ${he(servicePlanSummary(trailer?.type))}</td></tr>
  <tr><td>Total Monthly</td><td>${he(totalStr)}/month</td></tr>` : ""}
  ${agreementPaymentRows(rental).map((row) => `<tr><td>${he(row.label)}</td><td>${he(row.value)}</td></tr>`).join("\n  ")}
  <tr><td>Mileage</td><td>UNLIMITED — No mileage fees</td></tr>
  ${trailer?.type === "reefer" ? `<tr><td>Reefer Engine Hours</td><td>${trailer.engineHourRate ? `$${(trailer.engineHourRate / 100).toFixed(2)} per hour, billed monthly` : "INCLUDED — no hour allowance, no hour charges"}</td></tr>` : ""}
  ${pickupText ? `<tr><td>${amendment ? "Pickup" : "Requested Pickup"} Date &amp; Time</td><td>${he(pickupText)}</td></tr>` : ""}
</table>

<h2>Lessee (Renter)</h2>
<table>
  <tr><td>Company Name</td><td>${he(company?.name ?? "N/A")}</td></tr>
  <tr><td>Owner / Contact</td><td>${he(company?.ownerName ?? "N/A")}</td></tr>
  <tr><td>DOT Number</td><td>${he(company?.dotNumber ?? "N/A")}</td></tr>
  ${company?.mcNumber ? `<tr><td>MC Number</td><td>${he(company.mcNumber)}</td></tr>` : ""}
  <tr><td>Address</td><td>${he(company?.address ?? "N/A")}</td></tr>
  <tr><td>Phone</td><td>${he(company?.phone ?? "N/A")}</td></tr>
  <tr><td>Email</td><td>${he(renterEmail)}</td></tr>
</table>

<h2>Terms &amp; Conditions</h2>
<ol style="font-size:13px;line-height:1.7;">
  ${agreementClauses(rental, trailer).map((c) => `<li><strong>${he(c.title)}:</strong> ${he(c.text)}</li>`).join("\n  ")}
</ol>

<div class="sig-block">
  <p style="margin:0 0 8px;font-size:14px;"><strong>Electronic Signature</strong></p>
  <p style="margin:0 0 4px;font-size:13px;">Signed by: <strong>${he(signedByName)}</strong></p>
  <p style="margin:0 0 8px;font-size:13px;">Date: ${he(signedAtStr)}</p>
  <img src="data:image/png;base64,${signaturePng.toString("base64")}" alt="Signature" class="sig-img" />
  <p style="margin:8px 0 0;font-size:12px;color:#555;">
    By signing this agreement electronically, the renter confirms they have read, understand, and agree to all terms and conditions set forth herein.
    IP Address: ${he(ipAddress ?? "recorded")} · Timestamp: ${he(signedAt.toISOString())}
  </p>
</div>

<div class="footer">
  <p>This document was generated electronically by Deluxe Logistics Inc. Agreement ID: ${rental.id}</p>
</div>
<div class="watermark">EXECUTED COPY — Deluxe Logistics Inc. · ${signedAtStr}</div>
</body>
</html>`;
}
