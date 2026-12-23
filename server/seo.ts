// What agents and crawlers read without executing JavaScript.
//
// The React app is a client-rendered SPA, so the raw HTML used to contain
// nothing but a title. This module gives every public listing page a real
// <head> (title, description, Open Graph, JSON-LD) and a pre-rendered body
// inside #root that React replaces on mount, and it builds sitemap.xml and
// llms.txt from live inventory. Everything here is derived from the same
// PublicTrailer shape the JSON API serves, so the three never disagree.

import type { PublicTrailer } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { FAQ, faqById } from "@shared/faq";
import type { FaqEntry } from "@shared/faq";
import { HEAD_ONLY_PAGES, LANDING_LIST, MARKET, SERVICE_AREA, SERVICES_TITLE, WHERE, homeTitle, landingForPath, privateTitle, townList, trailerTitle } from "@shared/seo";
import type { Landing, PageHead } from "@shared/seo";
import { GUIDE_LIST, guideForPath } from "@shared/guides";
import type { Guide } from "@shared/guides";
import { FIRST_PAYMENT_RULE, LIST_PRICE_CENTS, SERVICE_PLAN, REEFER_UNIT, REEFER_UNIT_NOTE, RATE_INCLUDES, formatCents, listedRates, ratesPhrase, renterPays, servicePlanSummary, servicePlanWork } from "@shared/pricing";
import {
  formatTrailerAlt,
  formatTrailerName,
  formatTypeLabel,
  formatPrice,
  isRepresentativePhoto,
  REPRESENTATIVE_PHOTO_NOTE,
} from "@shared/trailer-format";
import { getPublicTrailers, getPublicTrailer } from "./public-trailers";

const SITE = COMPANY.siteUrl;
const BRAND = COMPANY.name;
const DEPOSIT = FIRST_PAYMENT_RULE;
const REVIEW = "Applications are typically reviewed within 24 hours.";
/** With a trailer type, what the plan covers on that unit. */
const planSentence = (type?: string) => `Optional ${SERVICE_PLAN.name}: ${formatCents(SERVICE_PLAN.monthlyCents)}/month covers ${servicePlanWork(type)}.`;
const PLAN = planSentence();

// "reefers $1,790/month and dry vans $1,390/month", read from listed inventory;
// null when nothing is listed or prices are mixed, and the copy goes generic.
function ratesEach(trailers: PublicTrailer[]): string | null {
  return ratesPhrase(listedRates(trailers), { unit: "/month", each: true, joiner: " and ", lower: true });
}

function titleCase(s: string): string {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

// IndexNow key (https://www.indexnow.org): the file /<key>.txt is served by
// routes.ts, which lets us tell Bing, Yandex and the engines that share their
// index to crawl a URL the moment it changes. Google does not take part.
export const INDEXNOW_KEY = "2cd63b5de2865555dac07bab4b1ca630";

// LocalBusiness/Service areaServed: the towns and states renters drive in from.
function areaServedLd() {
  return [
    ...SERVICE_AREA.towns.map((t) => ({ "@type": "City", name: `${t.name}, ${t.state}` })),
    ...SERVICE_AREA.states.map((s) => ({ "@type": "State", name: s.name })),
  ];
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}

export function absUrl(p: string): string {
  if (/^https?:\/\//i.test(p)) return p;
  return `${SITE}${p.startsWith("/") ? "" : "/"}${p}`;
}

export function trailerPath(t: Pick<PublicTrailer, "id">): string {
  return `/trailers/${t.id}`;
}

export function photoUrls(t: PublicTrailer): string[] {
  const sorted = [...t.photos].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.displayOrder - b.displayOrder;
  });
  return sorted.map((p) => absUrl(p.url));
}

// "$1,790/month, no mileage fees, reefer engine hours included"
export function priceSentence(t: PublicTrailer): string {
  const base = `${formatPrice(t.priceMonthly)}/month, no mileage fees`;
  if (t.type === "reefer") {
    return t.engineHourRate
      ? `${base}, plus ${formatPrice(t.engineHourRate)} per reefer engine hour`
      : `${base}, reefer engine hours included`;
  }
  return `${base}, no hidden fees`;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}

function fmtDate(d: Date | string | null | undefined): string {
  const date = d ? new Date(d) : new Date();
  return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString().slice(0, 10);
}

// ── <head> ────────────────────────────────────────────────────────────────

interface Meta {
  title: string;
  description: string;
  canonical: string;
  image?: string | null;
}

function metaTags(m: Meta): string {
  const lines = [
    `<title>${escapeHtml(m.title)}</title>`,
    `<meta name="description" content="${escapeHtml(m.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(m.canonical)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Deluxe Logistics" />`,
    `<meta property="og:title" content="${escapeHtml(m.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(m.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(m.canonical)}" />`,
    `<meta name="twitter:card" content="${m.image ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escapeHtml(m.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(m.description)}" />`,
  ];
  if (m.image) {
    lines.push(`<meta property="og:image" content="${escapeHtml(m.image)}" />`);
    lines.push(`<meta name="twitter:image" content="${escapeHtml(m.image)}" />`);
  }
  return lines.join("\n    ");
}

function jsonLd(obj: unknown): string {
  // "<" is escaped so a description can never close the script tag.
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;
}

function businessLd(trailers: PublicTrailer[]) {
  const prices = trailers.map((t) => t.priceMonthly);
  const n = trailers.length;
  const rates = ratesEach(trailers);
  const flat = rates ? `flat monthly rates (${rates})` : "flat monthly rates";
  return {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    "@id": `${SITE}/#business`,
    name: BRAND,
    url: SITE,
    email: COMPANY.email,
    description: `Deluxe Logistics rents reefer trailers and dry vans to carriers and owner-operators at ${flat}: unlimited miles and reefer engine hours included, month to month. ${PLAN} Pickup in ${WHERE}.`,
    address: {
      "@type": "PostalAddress",
      ...(YARD.address ? { streetAddress: YARD.address } : {}),
      addressLocality: YARD.city,
      addressRegion: YARD.state,
      postalCode: YARD.zip,
      addressCountry: "US",
    },
    openingHours: COMPANY.hoursSchema,
    areaServed: areaServedLd(),
    priceRange: "$$",
    makesOffer: [
      ...(n > 0
        ? [
            {
              "@type": "AggregateOffer",
              priceCurrency: "USD",
              offerCount: n,
              lowPrice: (Math.min(...prices) / 100).toFixed(2),
              highPrice: (Math.max(...prices) / 100).toFixed(2),
              description: `Monthly trailer rentals at a flat rate per unit${rates ? ` (${rates})` : ""}: unlimited miles and reefer engine hours included. ${FIRST_PAYMENT_RULE}`,
            },
          ]
        : []),
      {
        "@type": "Offer",
        name: `${SERVICE_PLAN.name} (optional add-on to any rental)`,
        description: `${servicePlanSummary()} ${SERVICE_PLAN.scope}`,
        priceCurrency: "USD",
        price: (SERVICE_PLAN.monthlyCents / 100).toFixed(2),
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: (SERVICE_PLAN.monthlyCents / 100).toFixed(2),
          priceCurrency: "USD",
          unitCode: "MON",
          unitText: "month",
        },
      },
    ],
  };
}

function faqLd(entries: FaqEntry[] = FAQ) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: entries.map(({ q, a }) => ({
      "@type": "Question",
      name: q,
      acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
}

function itemListLd(trailers: PublicTrailer[], name = "Trailers available to rent") {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    numberOfItems: trailers.length,
    itemListElement: trailers.map((t, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: absUrl(trailerPath(t)),
      name: formatTrailerName(t),
    })),
  };
}

function productLd(t: PublicTrailer) {
  const url = absUrl(trailerPath(t));
  const price = (t.priceMonthly / 100).toFixed(2);
  const additionalProperty = [
    { "@type": "PropertyValue", name: "Equipment type", value: formatTypeLabel(t.type) },
    ...(t.year ? [{ "@type": "PropertyValue", name: "Year", value: t.year }] : []),
    ...(t.location ? [{ "@type": "PropertyValue", name: "Location", value: t.location }] : []),
    ...(t.type === "reefer"
      ? [
          { "@type": "PropertyValue", name: "Reefer unit", value: REEFER_UNIT },
          t.engineHourRate
            ? { "@type": "PropertyValue", name: "Reefer engine hour rate (USD)", value: (t.engineHourRate / 100).toFixed(2) }
            : { "@type": "PropertyValue", name: "Reefer engine hours", value: "Included in the monthly rate" },
        ]
      : []),
    { "@type": "PropertyValue", name: `Optional ${SERVICE_PLAN.name} (USD per month)`, value: (SERVICE_PLAN.monthlyCents / 100).toFixed(2) },
  ];
  const photoNote = isRepresentativePhoto(photoUrls(t)[0]) ? ` ${REPRESENTATIVE_PHOTO_NOTE}` : "";
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: formatTrailerName(t),
    description: `${priceSentence(t)}. ${DEPOSIT} ${planSentence(t.type)}${t.description ? ` ${t.description}` : ""}${photoNote}`,
    image: photoUrls(t),
    sku: t.unitNumber ?? undefined,
    brand: t.make ? { "@type": "Brand", name: t.make } : undefined,
    category: "Trailer rental",
    url,
    additionalProperty,
    offers: {
      "@type": "Offer",
      url,
      priceCurrency: "USD",
      price,
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price,
        priceCurrency: "USD",
        unitCode: "MON",
        unitText: "month",
      },
      availability: "https://schema.org/InStock",
      businessFunction: "http://purl.org/goodrelations/v1#LeaseOut",
      areaServed: "US",
      seller: { "@type": "LocalBusiness", "@id": `${SITE}/#business`, name: BRAND, url: SITE },
    },
  };
}

export function homeHead(trailers: PublicTrailer[]): string {
  const n = trailers.length;
  const low = n ? formatPrice(Math.min(...trailers.map((t) => t.priceMonthly))) : null;
  const rates = ratesEach(trailers);
  const description = n
    ? `Rent a reefer or dry van in ${WHERE}: ${rates ? `${rates}, flat` : `from ${low}/month`}, unlimited miles, reefer engine hours included, month to month. ${PLAN} ${n} unit${n === 1 ? "" : "s"} available now. Apply online in minutes.`
    : `Reefer and dry van rentals in ${WHERE}, at a flat monthly rate with unlimited miles and reefer engine hours included. ${PLAN} Apply online in minutes.`;
  const image = trailers.map((t) => photoUrls(t)[0]).find(Boolean) ?? null;
  return [
    metaTags({ title: homeTitle(listedRates(trailers)), description, canonical: `${SITE}/`, image }),
    jsonLd(businessLd(trailers)),
    jsonLd(faqLd()),
    ...(n ? [jsonLd(itemListLd(trailers))] : []),
  ].join("\n    ");
}

export function trailerHead(t: PublicTrailer): string {
  const name = formatTrailerName(t);
  const title = trailerTitle(name, t.priceMonthly);
  const description = truncate(
    `${name} available now from ${BRAND} in ${WHERE}. ${priceSentence(t)}. ${DEPOSIT} ${planSentence(t.type)}${t.description ? ` ${t.description}` : ""}`,
    300,
  );
  return [
    metaTags({ title, description, canonical: absUrl(trailerPath(t)), image: photoUrls(t)[0] ?? null }),
    jsonLd(productLd(t)),
  ].join("\n    ");
}

// ── Pre-rendered body (visible until React mounts; the whole content for agents) ──

const PRERENDER_CSS = `<style>#ssr{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0a0a0b;color:#e7e7ea;min-height:100vh;padding:32px 20px;line-height:1.55;max-width:960px;margin:0 auto}#ssr a{color:#ff7b7b}#ssr h1{font-size:30px;line-height:1.15;margin:0 0 10px}#ssr h2{font-size:19px;margin:28px 0 8px}#ssr ul,#ssr ol{padding-left:20px}#ssr li{margin:7px 0}#ssr ul.units{list-style:none;padding:0}#ssr li.unit{display:flex;gap:14px;align-items:flex-start;margin:14px 0}#ssr li.unit img{width:150px;height:112px;object-fit:cover;border-radius:8px;flex:none;background:#18181b}#ssr img.hero{width:100%;max-width:640px;aspect-ratio:4/3;object-fit:cover;border-radius:10px;background:#18181b}#ssr dt{font-weight:700;margin-top:12px}#ssr dd{margin:2px 0 0}#ssr p{margin:6px 0}#ssr .muted{color:#a1a1aa;font-size:14px}</style>`;

function unitLine(t: PublicTrailer): string {
  const name = escapeHtml(formatTrailerName(t));
  const unit = t.unitNumber ? ` (Unit ${escapeHtml(t.unitNumber)})` : "";
  const desc = t.description ? ` ${escapeHtml(t.description)}` : "";
  const photo = photoUrls(t)[0];
  const img = photo
    ? `<a href="${trailerPath(t)}"><img src="${escapeHtml(photo)}" alt="${escapeHtml(formatTrailerAlt(t))}" width="150" height="112" loading="lazy" /></a>`
    : "";
  return `<li class="unit">${img}<div><a href="${trailerPath(t)}"><strong>${name}</strong></a>${unit} — ${escapeHtml(priceSentence(t))}.${desc} <a href="/apply/${t.id}">Apply</a></div></li>`;
}

function contactLines(): string {
  return `<p class="muted">${escapeHtml(BRAND)} · Yard: ${escapeHtml(YARD.fullAddress)}, ${escapeHtml(YARD.landmark)} · ${escapeHtml(COMPANY.hours)} · <a href="mailto:${COMPANY.email}">${COMPANY.email}</a> · Mailing address: ${escapeHtml(COMPANY.fullAddress)}</p>
<p class="muted">For agents and developers: JSON inventory at <a href="/api/trailers">/api/trailers</a>, <a href="/sitemap.xml">sitemap.xml</a>, <a href="/llms.txt">llms.txt</a>.</p>`;
}

export function homeBody(trailers: PublicTrailer[]): string {
  const n = trailers.length;
  const rates = ratesPhrase(listedRates(trailers));
  const units = n
    ? `<ul class="units">\n${trailers.map(unitLine).join("\n")}\n</ul>`
    : `<p>No units are listed right now. Email <a href="mailto:${COMPANY.email}">${COMPANY.email}</a> to ask about upcoming availability.</p>`;
  return `<div id="ssr">
${PRERENDER_CSS}
<h1>Rent a reefer or dry van in ${escapeHtml(MARKET.cityState)}. ${escapeHtml(rates ? `${rates}, reefer hours included.` : "Flat monthly rates, reefer hours included.")}</h1>
<p>${escapeHtml(BRAND)} rents reefer trailers and dry vans to carriers and owner-operators from our yard in ${escapeHtml(WHERE)}, at a flat monthly rate per unit. No mileage fees. Reefer engine hours included. ${escapeHtml(DEPOSIT)} ${escapeHtml(REVIEW)}</p>
<p>${[...LANDING_LIST.map((l) => ({ path: l.path, text: l.cta })), ...GUIDE_LIST.map((g) => ({ path: g.path, text: g.nav }))].map((o) => `<a href="${o.path}">${escapeHtml(o.text)}</a>`).join(" · ")}</p>
<h2>Available now: ${n} unit${n === 1 ? "" : "s"}</h2>
${units}
<h2>What the rate includes</h2>
<ul>
${RATE_INCLUDES.map((line) => `<li>${escapeHtml(line)}</li>`).join("\n")}
</ul>
<p>What you still pay: ${escapeHtml(renterPays())}</p>
<h2>Optional ${escapeHtml(SERVICE_PLAN.name)}: ${escapeHtml(formatCents(SERVICE_PLAN.monthlyCents))}/month</h2>
<p>${escapeHtml(servicePlanSummary())} ${escapeHtml(SERVICE_PLAN.scope)} Add it on the application; it is billed with the rent.</p>
<h2>Reefer units</h2>
<p>Every refrigerated trailer runs a ${escapeHtml(REEFER_UNIT)} unit. ${escapeHtml(REEFER_UNIT_NOTE)} Engine hours are included in the rate.</p>
<h2>Trailer rentals for the I-81 corridor</h2>
<p>${escapeHtml(SERVICE_AREA.summary)}</p>
<p>Carriers drive in from ${escapeHtml(townList())}.</p>
<h2>How it works</h2>
<ol>
<li>Pick a unit above and open its page.</li>
<li>Submit the online application: company and contact details, DOT number (MC if you have one), intended use. Applicants must be 18 or older.</li>
<li>Sign the rental agreement online, pay the first month's rent and a one-month refundable deposit, and pick up at our yard in ${escapeHtml(YARD.cityState)}, ${escapeHtml(YARD.landmark)}.</li>
</ol>
<h2>Frequently asked questions</h2>
<dl>
${FAQ.map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
${contactLines()}
</div>`;
}

export function trailerBody(t: PublicTrailer): string {
  const name = escapeHtml(formatTrailerName(t));
  const features = t.features.length
    ? `<h2>Features</h2><ul>${t.features.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>`
    : "";
  const urls = photoUrls(t);
  const hero = urls[0] ? `<img class="hero" src="${escapeHtml(urls[0])}" alt="${escapeHtml(formatTrailerAlt(t))}" width="640" height="480" />` : "";
  const photos = urls.length
    ? `<p class="muted">${urls.length} photo${urls.length === 1 ? "" : "s"} on the listing.${isRepresentativePhoto(urls[0]) ? ` ${escapeHtml(REPRESENTATIVE_PHOTO_NOTE)}` : ""}</p>`
    : "";
  return `<div id="ssr">
${PRERENDER_CSS}
<p class="muted"><a href="/">← All available trailers</a></p>
<h1>${name}${t.unitNumber ? ` <span class="muted">(Unit ${escapeHtml(t.unitNumber)})</span>` : ""}</h1>
${hero}
<p><strong>${escapeHtml(formatPrice(t.priceMonthly))}/month</strong> — ${escapeHtml(priceSentence(t).replace(/^[^,]+,\s*/, ""))}. ${escapeHtml(DEPOSIT)}</p>
${t.location ? `<p class="muted">Location: ${escapeHtml(t.location)}</p>` : ""}
${t.vinLast6 ? `<p class="muted">VIN ending in ${escapeHtml(t.vinLast6)}</p>` : ""}
${t.description ? `<p>${escapeHtml(t.description)}</p>` : ""}
${t.type === "reefer" ? `<p>Reefer unit: ${escapeHtml(REEFER_UNIT)}. ${escapeHtml(REEFER_UNIT_NOTE)} Engine hours are included in the rate.</p>` : ""}
<p>${escapeHtml(planSentence(t.type))}</p>
${features}
${photos}
<p><a href="/apply/${t.id}">Apply to rent this unit</a> — ${escapeHtml(REVIEW)}</p>
${contactLines()}
</div>`;
}

// ── Landing pages: /reefer-rental, /dry-van-rental ─────────────────────────

function serviceLd(page: Landing, units: PublicTrailer[]) {
  const cents = listedRates(units).find((r) => r.type === page.type)?.cents ?? LIST_PRICE_CENTS[page.type];
  const price = (cents / 100).toFixed(2);
  return {
    "@context": "https://schema.org",
    "@type": "Service",
    "@id": `${absUrl(page.path)}#service`,
    name: page.h1,
    serviceType: page.type === "reefer" ? "Reefer trailer rental" : "Dry van trailer rental",
    description: page.description,
    url: absUrl(page.path),
    provider: { "@type": "LocalBusiness", "@id": `${SITE}/#business`, name: BRAND, url: SITE },
    areaServed: areaServedLd(),
    offers: {
      "@type": "Offer",
      priceCurrency: "USD",
      price,
      priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency: "USD", unitCode: "MON", unitText: "month" },
      availability: units.length ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      businessFunction: "http://purl.org/goodrelations/v1#LeaseOut",
    },
  };
}

function breadcrumbLd(page: { h1: string; path: string }) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE}/` },
      { "@type": "ListItem", position: 2, name: page.h1, item: absUrl(page.path) },
    ],
  };
}

export function landingHead(page: Landing, trailers: PublicTrailer[]): string {
  const units = trailers.filter((t) => t.type === page.type);
  const image = units.map((t) => photoUrls(t)[0]).find(Boolean) ?? null;
  return [
    metaTags({ title: page.title, description: page.description, canonical: absUrl(page.path), image }),
    jsonLd(serviceLd(page, units)),
    jsonLd(breadcrumbLd(page)),
    jsonLd(faqLd(faqById(page.faq))),
    ...(units.length ? [jsonLd(itemListLd(units, `${titleCase(page.nouns)} available to rent`))] : []),
  ].join("\n    ");
}

export function landingBody(page: Landing, trailers: PublicTrailer[]): string {
  const units = trailers.filter((t) => t.type === page.type);
  const n = units.length;
  const cents = listedRates(units).find((r) => r.type === page.type)?.cents ?? LIST_PRICE_CENTS[page.type];
  const other = LANDING_LIST.find((l) => l.type !== page.type)!;
  const includes = RATE_INCLUDES.filter((line) => page.type === "reefer" || !/reefer/i.test(line));
  const li = (s: string) => `<li>${escapeHtml(s)}</li>`;
  const unitsHtml = n
    ? `<ul class="units">\n${units.map(unitLine).join("\n")}\n</ul>`
    : `<p>No ${escapeHtml(page.nouns)} are listed right now. Email <a href="mailto:${COMPANY.email}">${COMPANY.email}</a> to ask about upcoming availability, or <a href="${other.path}">${escapeHtml(other.cta.toLowerCase())}</a>.</p>`;
  return `<div id="ssr">
${PRERENDER_CSS}
<p class="muted"><a href="/">${escapeHtml(BRAND)}</a> › ${escapeHtml(page.cta)}</p>
<h1>${escapeHtml(page.h1)}</h1>
<p>${escapeHtml(page.lead)}</p>
<h2>${escapeHtml(titleCase(page.nouns))} available now: ${n}</h2>
${unitsHtml}
<h2>What ${escapeHtml(formatPrice(cents))} a month includes</h2>
<ul>
${includes.map(li).join("\n")}
</ul>
<p>What you still pay: ${escapeHtml(renterPays(page.type))}</p>
<p>${escapeHtml(page.plan)}</p>
${page.body.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}
<h2>On the lot</h2>
<ul>
${page.specs.map(li).join("\n")}
</ul>
<h2>Who rents ${escapeHtml(page.nouns)} from us</h2>
<ul>
${page.renters.map(li).join("\n")}
</ul>
<h2>Pick up in ${escapeHtml(YARD.cityState)}, off I-81</h2>
<p>${escapeHtml(SERVICE_AREA.summary)}</p>
<p>Carriers drive in from ${escapeHtml(townList())}.</p>
<h2>Frequently asked questions</h2>
<dl>
${faqById(page.faq).map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
<h2>How to rent a ${escapeHtml(page.noun)}</h2>
<ol>
<li>Pick a unit above and open its page.</li>
<li>Submit the online application: company and contact details, DOT number (MC if you have one), intended use. Applicants must be 18 or older.</li>
<li>Sign the rental agreement online, pay the first month's rent and a one-month refundable deposit, and pick up at our yard in ${escapeHtml(YARD.cityState)}, ${escapeHtml(YARD.landmark)}.</li>
</ol>
<p>Also from this yard: <a href="${other.path}">${escapeHtml(other.cta)}</a>. ${GUIDE_LIST.map((g) => `<a href="${g.path}">${escapeHtml(g.nav)}</a>`).join(". ")}. <a href="/">All available trailers</a>.</p>
${contactLines()}
</div>`;
}

export function servicesHead(): string {
  return metaTags({
    title: SERVICES_TITLE,
    description: `The reefer trailers and dry vans ${BRAND} rents in ${WHERE}: ${REEFER_UNIT} reefer units, 53-foot dry vans, flat monthly rates with reefer engine hours and unlimited miles included, and the optional ${SERVICE_PLAN.name}.`,
    canonical: `${SITE}/services`,
  });
}

// ── Guide pages: /reefer-trailer-rental-virginia, /reefer-trailer-rental-cost ──

export function guideHead(guide: Guide, trailers: PublicTrailer[]): string {
  const reefers = trailers.filter((t) => t.type === "reefer");
  const image = reefers.map((t) => photoUrls(t)[0]).find(Boolean) ?? null;
  return [
    metaTags({ title: guide.title, description: guide.description, canonical: absUrl(guide.path), image }),
    jsonLd({
      "@context": "https://schema.org",
      "@type": "WebPage",
      "@id": `${absUrl(guide.path)}#page`,
      name: guide.h1,
      description: guide.description,
      url: absUrl(guide.path),
      about: { "@type": "Service", serviceType: "Reefer trailer rental", provider: { "@type": "LocalBusiness", "@id": `${SITE}/#business`, name: BRAND, url: SITE }, areaServed: areaServedLd() },
    }),
    jsonLd(breadcrumbLd(guide)),
    jsonLd(faqLd(faqById(guide.faq))),
    ...(reefers.length ? [jsonLd(itemListLd(reefers, "Reefers available to rent"))] : []),
  ].join("\n    ");
}

export function guideBody(guide: Guide, trailers: PublicTrailer[]): string {
  const reefers = trailers.filter((t) => t.type === "reefer");
  const li = (s: string) => `<li>${escapeHtml(s)}</li>`;
  const sections = guide.sections
    .map((s) => {
      const table = s.table
        ? `<table><thead><tr>${s.table.head.map((h) => `<th align="left">${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${s.table.rows
            .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table>`
        : "";
      return `<h2>${escapeHtml(s.heading)}</h2>
${(s.paragraphs ?? []).map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}
${s.bullets ? `<ul>\n${s.bullets.map(li).join("\n")}\n</ul>` : ""}
${table}`;
    })
    .join("\n");
  const others = [...LANDING_LIST.map((l) => ({ path: l.path, text: l.cta })), ...GUIDE_LIST.filter((g) => g.path !== guide.path).map((g) => ({ path: g.path, text: g.nav }))];
  return `<div id="ssr">
${PRERENDER_CSS}
<p class="muted"><a href="/">${escapeHtml(BRAND)}</a> › ${escapeHtml(guide.nav)}</p>
<h1>${escapeHtml(guide.h1)}</h1>
<p>${escapeHtml(guide.lead)}</p>
${sections}
<h2>Reefers available now: ${reefers.length}</h2>
${reefers.length ? `<ul class="units">\n${reefers.map(unitLine).join("\n")}\n</ul>` : `<p>No reefers are listed right now. <a href="/">See all available trailers</a>.</p>`}
<h2>Frequently asked questions</h2>
<dl>
${faqById(guide.faq).map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
<p>${others.map((o) => `<a href="${o.path}">${escapeHtml(o.text)}</a>`).join(" · ")} · <a href="/">All available trailers</a></p>
${contactLines()}
</div>`;
}

// A public page with no pre-rendered body: its own title, description and canonical.
function pageHead(page: PageHead): string {
  return metaTags({ title: page.title, description: page.description, canonical: absUrl(page.path) });
}

// Everything kept out of search: a title, noindex, and enough Open Graph for a
// shared link to preview. No canonical: pointing one of these at another page
// while also saying noindex sends a crawler two different instructions.
function privateHead(pathname: string): string {
  const title = privateTitle(pathname);
  const description = `${BRAND} rents reefer trailers and dry vans at a flat monthly rate. Pickup in ${WHERE}.`;
  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="robots" content="noindex" />`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Deluxe Logistics" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:card" content="summary" />`,
  ].join("\n    ");
}

// ── sitemap.xml and llms.txt ─────────────────────────────────────────────

export function buildSitemap(trailers: PublicTrailer[]): string {
  const newest = trailers.reduce<Date | null>((acc, t) => {
    const d = new Date(t.createdAt);
    return !acc || d > acc ? d : acc;
  }, null);
  const url = (loc: string, lastmod: string, changefreq: string, priority: string) =>
    `  <url><loc>${escapeHtml(loc)}</loc><lastmod>${lastmod}</lastmod><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    url(`${SITE}/`, fmtDate(newest), "daily", "1.0"),
    ...LANDING_LIST.map((l) => url(absUrl(l.path), fmtDate(newest), "daily", "0.9")),
    ...GUIDE_LIST.map((g) => url(absUrl(g.path), fmtDate(newest), "weekly", "0.8")),
    url(`${SITE}/services`, fmtDate(newest), "monthly", "0.6"),
    url(`${SITE}/jobs`, fmtDate(newest), "monthly", "0.4"),
    url(`${SITE}/legal`, fmtDate(newest), "yearly", "0.2"),
    ...trailers.map((t) => url(absUrl(trailerPath(t)), fmtDate(t.createdAt), "weekly", "0.8")),
    `</urlset>`,
  ];
  return lines.join("\n");
}

export function buildLlmsTxt(trailers: PublicTrailer[]): string {
  const n = trailers.length;
  const prices = trailers.map((t) => t.priceMonthly);
  const rates = listedRates(trailers);
  const range = rates.length
    ? ratesPhrase(rates, { unit: "/month", each: true, lower: true })
    : n
      ? `${formatPrice(Math.min(...prices))} to ${formatPrice(Math.max(...prices))}/month`
      : "see unit pages";
  const unitBlock = n
    ? trailers
        .map((t) => {
          const bits = [
            `- ${formatTrailerName(t)}${t.unitNumber ? ` (Unit ${t.unitNumber})` : ""} — ${priceSentence(t)}`,
            t.vinLast6 ? `VIN ending ${t.vinLast6}` : null,
            `${t.photos.length} photo${t.photos.length === 1 ? "" : "s"}`,
            t.description ?? null,
          ].filter(Boolean);
          return `${bits.join(" — ")}\n  Listing: ${absUrl(trailerPath(t))}\n  Apply: ${absUrl(`/apply/${t.id}`)}`;
        })
        .join("\n")
    : "- No units are listed right now. Email us about upcoming availability.";

  return `# ${BRAND} — trailers.rentals

> Reefer and dry van trailer rentals in ${WHERE}, for freight carriers and owner-operators. ${rates.length ? `${ratesPhrase(rates)}, flat` : "Flat monthly rates"}: unlimited miles and reefer engine hours included, month to month. Apply online; ${REVIEW.charAt(0).toLowerCase()}${REVIEW.slice(1)}

## Pricing (as of ${fmtDate(null)})

- Monthly rate: ${range}, flat, listed per unit below. The rate includes unlimited miles and, on refrigerated units, reefer engine hours
- Mileage fees: none
- Reefer engine hours: included in the monthly rate (an hourly rate would be shown on the unit if one were ever set)
- ${FIRST_PAYMENT_RULE} It is paid online after you are approved and sign the agreement; monthly billing starts 30 days later
- Optional ${SERVICE_PLAN.name}: ${formatCents(SERVICE_PLAN.monthlyCents)}/month, chosen on the application and billed with the rent. ${servicePlanSummary()} ${SERVICE_PLAN.scope}
- What the renter still pays: ${renterPays()}
- Term: month to month, 30 days' notice to end. No fleet minimum
- Application fee: none
- Reefer units: every refrigerated trailer runs a ${REEFER_UNIT} unit (${REEFER_UNIT_NOTE.replace(/\.$/, "")})

## Pages

${LANDING_LIST.map((l) => `- ${l.cta}: ${absUrl(l.path)}`).join("\n")}
${GUIDE_LIST.map((g) => `- ${g.nav}: ${absUrl(g.path)}`).join("\n")}
- Equipment and services: ${SITE}/services

## Available units (${n})

${unitBlock}

## How to rent

1. Open a unit's listing page and click Apply.
2. Submit the application: company name, owner/officer name, email, phone, DOT number (MC number if you have one), intended use. Applicants must be 18 or older.
3. ${REVIEW} Once approved you sign the rental agreement online, pay the first month's rent and a one-month refundable deposit, and pick up at our yard.

## Location and contact

- Pickup yard: ${YARD.fullAddress}, ${YARD.landmark}
- Serving: ${townList()}
- Mailing address: ${BRAND}, ${COMPANY.fullAddress}
- Hours: ${COMPANY.hours}
- Email: ${COMPANY.email}
- Web: ${SITE}

## Machine-readable

- Available units as JSON: ${SITE}/api/trailers
- One unit: ${SITE}/api/trailers/{id}
- Sitemap: ${SITE}/sitemap.xml
- Fields: id, unitNumber, type (reefer | dry_van), make, model, year, priceMonthly (USD cents), engineHourRate (USD cents per hour; null means engine hours are included in the monthly rate), features[], location, vinLast6, photos[].url (relative to ${SITE})
`;
}

// ── Template injection ──────────────────────────────────────────────────

const HEAD_START = "<!--seo:head-->";
const HEAD_END = "<!--/seo:head-->";

export function injectHead(template: string, head: string): string {
  const start = template.indexOf(HEAD_START);
  const end = template.indexOf(HEAD_END);
  if (start !== -1 && end > start) {
    return `${template.slice(0, start)}${HEAD_START}\n    ${head}\n    ${template.slice(end)}`;
  }
  // Fallback if the markers were stripped: at least swap the title.
  return template.replace(/<title>[\s\S]*?<\/title>/, head);
}

export function injectBody(template: string, body: string): string {
  return template.replace(/<div id="root"><\/div>/, `<div id="root">${body}</div>`);
}

export interface RenderedPage {
  html: string;
  status: number;
  /** The page is kept out of search; the caller also sends X-Robots-Tag: noindex. */
  noindex?: boolean;
}

// Which pages search engines may index is decided here and nowhere else: the
// home page, the landing pages, /services, the head-only pages and each listed
// unit, the same set buildSitemap() lists. Every other path the app serves
// (application forms, sign-in, dashboards, token links, unknown URLs) is
// marked noindex.
export async function renderIndexHtml(pathname: string, template: string): Promise<RenderedPage> {
  const path = pathname.replace(/\/+$/, "") || "/";
  try {
    if (path === "/" || path === "/index.html") {
      const trailers = await getPublicTrailers();
      return { html: injectBody(injectHead(template, homeHead(trailers)), homeBody(trailers)), status: 200 };
    }
    const landing = landingForPath(path);
    if (landing) {
      const trailers = await getPublicTrailers();
      return { html: injectBody(injectHead(template, landingHead(landing, trailers)), landingBody(landing, trailers)), status: 200 };
    }
    const guide = guideForPath(path);
    if (guide) {
      const trailers = await getPublicTrailers();
      return { html: injectBody(injectHead(template, guideHead(guide, trailers)), guideBody(guide, trailers)), status: 200 };
    }
    if (path === "/services") {
      return { html: injectHead(template, servicesHead()), status: 200 };
    }
    const headOnly = HEAD_ONLY_PAGES.find((p) => p.path === path);
    if (headOnly) {
      return { html: injectHead(template, pageHead(headOnly)), status: 200 };
    }
    const m = path.match(/^\/trailers\/([0-9a-f-]{8,})$/i);
    if (m) {
      const t = await getPublicTrailer(m[1]);
      if (t) return { html: injectBody(injectHead(template, trailerHead(t)), trailerBody(t)), status: 200 };
      // Unknown or unlisted unit: the SPA shows its "not listed" state; crawlers get a 404.
      return { html: injectHead(template, privateHead(path)), status: 404, noindex: true };
    }
    return { html: injectHead(template, privateHead(path)), status: 200, noindex: true };
  } catch (err) {
    console.error("[seo] pre-render failed, serving the plain template:", err);
  }
  // A failed render falls back to the template's own head and stays indexable:
  // a database blip while a crawler visits must never noindex a public page.
  return { html: template, status: 200 };
}
