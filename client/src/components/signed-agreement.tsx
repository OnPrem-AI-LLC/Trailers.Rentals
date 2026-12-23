import { Download, FileText } from "lucide-react";
import { COMPANY } from "@shared/constants";
import type { Rental } from "@shared/schema";

const LINK = "inline-flex min-h-11 items-center gap-1.5 font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

type Signed = Pick<Rental, "agreementUrl" | "signedByName" | "agreementSignedAt">;

/** The agreement as it was stored when the renter signed it, and any earlier ones it replaced. */
export default function SignedAgreement({ rental, earlier = [] }: { rental: Signed; earlier?: { id: string; fileName: string; url: string }[] }) {
  if (!rental.agreementSignedAt && !earlier.length) return null;
  return (
    <div className="mt-4 border-t border-border pt-3 text-left text-[0.9375rem]">
      <h4 className="lettering text-2xl font-normal">Your signed agreement</h4>
      {rental.agreementSignedAt && (
        <>
          <p className="mt-1">
            Signed{rental.signedByName ? ` by ${rental.signedByName}` : ""} on{" "}
            {new Date(rental.agreementSignedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone })}.
          </p>
          {rental.agreementUrl ? (
            <p className="flex flex-wrap gap-x-6">
              <a href={rental.agreementUrl} target="_blank" rel="noreferrer" className={LINK}><FileText className="h-4 w-4" /> View</a>
              <a href={`${rental.agreementUrl}?download=1`} className={LINK}><Download className="h-4 w-4" /> Download</a>
            </p>
          ) : (
            <p className="mt-1">There is no stored copy to show here. Write to {COMPANY.email} for one.</p>
          )}
        </>
      )}
      {earlier.map((doc) => (
        <p key={doc.id}>
          <a href={doc.url} target="_blank" rel="noreferrer" className={LINK}><FileText className="h-4 w-4 shrink-0" /> {doc.fileName.replace(/\.html$/, "")}</a>
        </p>
      ))}
    </div>
  );
}
