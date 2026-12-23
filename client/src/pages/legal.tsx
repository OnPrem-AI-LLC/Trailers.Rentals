import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { COMPANY, YARD } from "@shared/constants";

// The title stays "Copyright Agent" so it matches what will be filed at
// dmca.copyright.gov; the page avoids calling it "our designated agent"
// until that filing exists. Contact details come from COMPANY so the
// address published here and the one on file cannot drift apart.
const DMCA_AGENT_NAME = "Copyright Agent, Deluxe Logistics Inc.";

// 17 U.S.C. 512(c)(2) requires the agent's telephone number both on the site
// and in the Copyright Office filing. COMPANY.phone is empty until Sam
// supplies it; the Telephone lines below are omitted while it is, and the
// safe harbour cannot be relied on until the number is published.
const PHONE: string = COMPANY.phone;

// The six elements a notification must contain under 17 U.S.C. 512(c)(3)(A).
const NOTICE_ELEMENTS = [
  "A physical or electronic signature of a person authorized to act on behalf of the owner of an exclusive right that is allegedly infringed.",
  "Identification of the copyrighted work claimed to have been infringed, or, if multiple works at a single online site are covered by a single notification, a representative list of such works at that site.",
  "Identification of the material that is claimed to be infringing or to be the subject of infringing activity and that is to be removed or access to which is to be disabled, and information reasonably sufficient to permit us to locate the material.",
  "Information reasonably sufficient to permit us to contact you, such as an address, telephone number, and, if available, an email address.",
  "A statement that you have a good faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law.",
  "A statement that the information in the notification is accurate, and under penalty of perjury, that you are authorized to act on behalf of the owner of an exclusive right that is allegedly infringed.",
];

// What a counter-notification must contain under 17 U.S.C. 512(g)(3).
const COUNTER_NOTICE_ELEMENTS = [
  "Your physical or electronic signature.",
  "Identification of the material that was removed or disabled and the location at which it appeared before it was removed or disabled.",
  "A statement under penalty of perjury that you have a good faith belief the material was removed or disabled as a result of mistake or misidentification.",
  "Your name, address and telephone number, and a statement that you consent to the jurisdiction of the federal district court for the judicial district in which your address is located (or, if your address is outside the United States, for any judicial district in which Deluxe Logistics Inc. may be found).",
  "A statement that you will accept service of process from the person who submitted the original notice or their agent.",
];

export default function LegalPage() {
  return (
    <PageShell width="medium">
      <PageTitle
        kicker="Legal"
        title="Legal notices"
        lead="Who operates this site, how to reach us, and how to report copyright infringement."
      />

      <div className="space-y-8 text-[1.0625rem] leading-[1.65]">
        {/* Operator */}
        <Panel title="Site operator">
          <div className="space-y-1">
            <p className="font-bold">{COMPANY.name}</p>
            <p>Registered and mailing address:</p>
            <p>{COMPANY.address}</p>
            <p>{COMPANY.city}, {COMPANY.state} {COMPANY.zip}</p>
            <p>United States</p>
            {PHONE !== "" && (
              <p>Telephone: {PHONE}</p>
            )}
          </div>
        </Panel>

        {/* Contact */}
        <Panel title="Contact">
          <div className="space-y-1">
            <p>
              General inquiries:{" "}
              <a href={`mailto:${COMPANY.email}`} className="break-words font-bold text-primary underline underline-offset-4 hover:decoration-2">{COMPANY.email}</a>
            </p>
            <p>Office hours: {COMPANY.hours}</p>
            <p>Mailing address: {COMPANY.fullAddress}</p>
            <p>Pickup and return yard: {YARD.fullAddress}, {YARD.landmark}</p>
          </div>
        </Panel>

        {/* DMCA */}
        <div className="space-y-6">
          <h2 className="border-b-[3px] border-maroon pb-2 text-[clamp(1.375rem,3vw,1.75rem)] leading-[1.15]">Copyright infringement claims (DMCA)</h2>
          <p>
            Deluxe Logistics Inc. respects the intellectual property rights of others. If you believe
            material on this site infringes a copyright you own or control, you may report it under the
            Digital Millennium Copyright Act, 17 U.S.C. 512. To report claimed infringement, send a
            written notification to the contact below.
          </p>

          <Panel as="h3" title="Copyright contact">
            <div className="space-y-1">
              <p className="font-bold">{DMCA_AGENT_NAME}</p>
              <p>Mailing address: {COMPANY.fullAddress}</p>
              {PHONE !== "" && (
                <p>Telephone: {PHONE}</p>
              )}
              <p>
                <a href={`mailto:${COMPANY.dmcaEmail}`} className="break-words font-bold text-primary underline underline-offset-4 hover:decoration-2">{COMPANY.dmcaEmail}</a>
              </p>
            </div>
          </Panel>

          <div>
            <h3 className="lettering mb-2 text-[1.625rem] !leading-[1.1]">What a takedown notice must contain</h3>
            <p className="mb-4">
              Under 17 U.S.C. 512(c)(3), a notification is effective only if it is a written communication
              that includes substantially all of the following:
            </p>
            <ol className="space-y-3">
              {NOTICE_ELEMENTS.map((text, i) => (
                <li key={i} className="flex items-start gap-3.5">
                  <span className="w-6 shrink-0 text-right font-display text-xl leading-[1.4] text-heading">
                    {i + 1}
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
          </div>

          <Notice>
            <p>
              Under 17 U.S.C. 512(f), anyone who knowingly materially misrepresents that material is
              infringing, or that it was removed by mistake, may be liable for damages, including costs
              and attorneys' fees.
            </p>
          </Notice>

          <div>
            <h3 className="lettering mb-2 text-[1.625rem] !leading-[1.1]">Counter-notices</h3>
            <p className="mb-4">
              If material you posted was removed or disabled in response to a notice and you believe
              this was a mistake or misidentification, you may send a counter-notification to the
              contact above. Counter-notices are handled under 17 U.S.C. 512(g) and must include:
            </p>
            <ol className="space-y-3 mb-4">
              {COUNTER_NOTICE_ELEMENTS.map((text, i) => (
                <li key={i} className="flex items-start gap-3.5">
                  <span className="w-6 shrink-0 text-right font-display text-xl leading-[1.4] text-heading">
                    {i + 1}
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
            <p>
              On receipt of a valid counter-notice we will forward it to the original complainant and
              will restore the material not less than 10 nor more than 14 business days after we receive
              a valid counter-notice, unless the complainant first notifies us that it has filed a court
              action seeking to restrain the activity.
            </p>
          </div>

          <div>
            <h3 className="lettering mb-2 text-[1.625rem] !leading-[1.1]">Repeat infringers</h3>
            <p>
              Consistent with 17 U.S.C. 512(i), the accounts of renters who are repeat infringers are
              terminated in appropriate circumstances.
            </p>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
