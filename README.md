# trailers.rentals

Trailer rental platform for [Deluxe Logistics Inc.](https://trailers.rentals). Pickup yard in Inwood, WV, just off I-81 at exit 5 south of Martinsburg.
Carriers and owner-operators browse available reefers and dry vans, apply online, get checked
against FMCSA SAFER, e-sign the agreement, make the first payment, and pick up with a QR code.

## Stack

- **Client:** React 18, Vite, Tailwind, shadcn/ui, wouter, TanStack Query (`client/`)
- **Server:** Express, Drizzle ORM on Postgres, express-session (`server/`)
- **Shared:** schema, constants, FAQ and display helpers used by both (`shared/`)
- **Services:** Stripe (first payment + monthly subscription), Resend (email), Cloudinary (photos), FMCSA SAFER lookup
- **Hosting:** Railway (Nixpacks, `npm run build` then `npm run start`)

## Run locally

```bash
cp .env.example .env   # fill in DATABASE_URL, SESSION_SECRET, Stripe/Resend keys
npm ci
npm run db:push        # push shared/schema.ts to the database
npm run dev            # http://localhost:5000
```

`npm run check` typechecks. `npm run build` produces `dist/` (client in `dist/public`, server in `dist/index.js`).

## What the public sees

Only trailers with status `available` are public. Rented and in-service units disappear from the
site, the JSON API, the sitemap and `llms.txt` automatically; an admin brings a unit back with
**Publish to site** on the inventory page (`/admin/inventory`).

Public endpoints never include the full VIN or the registration document
(see `server/public-trailers.ts`).

| URL | What it is |
|---|---|
| `/` | Listings. The server pre-renders inventory, FAQ and JSON-LD into the HTML, so agents and crawlers that don't run JavaScript still get the catalog (`server/seo.ts`). |
| `/trailers/:id` | One unit, with its own title, Open Graph tags and Product/Offer JSON-LD. Unlisted units return 404. |
| `/api/trailers` | Available units as JSON. |
| `/sitemap.xml`, `/llms.txt` | Generated from live inventory. |

## Search

Search copy (page titles, the two landing pages, the service area) lives in `shared/seo.ts`; the FAQ in
`shared/faq.ts` is worded the way people search and is served as FAQPage JSON-LD. The two guide pages (`/reefer-trailer-rental-virginia`, `/reefer-trailer-rental-cost`) have their copy in
`shared/guides.ts` and render through `client/src/pages/guide.tsx`. `/reefer-rental` and
`/dry-van-rental` are pre-rendered by `server/seo.ts` with a Service, BreadcrumbList, FAQPage and
ItemList, listed in the sitemap, and rendered client-side by `client/src/pages/landing.tsx`. The IndexNow
key file (`/<key>.txt`, key in `server/seo.ts`) lets a deploy ping Bing and Yandex with changed URLs.
Google is told about the site only through Search Console, which is a manual, account-level step.

What may be indexed is decided in one place, `renderIndexHtml` in `server/seo.ts`: the home page, the
landing pages, `/services`, `/jobs`, `/legal` and each listed unit, the same set the sitemap lists. Every
other path the app serves (application forms, sign-in, dashboards, token links, unknown URLs) gets
`noindex` in the markup and an `X-Robots-Tag: noindex` header. `robots.txt` does not block those paths,
because a crawler has to fetch a page to see its noindex. A new public page needs an entry there and in
`buildSitemap`, or it will be served noindex.

## Pricing and inventory data

Prices are per unit (`trailers.price_monthly`, in cents) and edited in the admin inventory form; the
list prices per type (reefers $1,790/month, dry vans $1,390/month), the optional Service Plan
($250/month: tires and brakes, plus oil changes on reefers; `servicePlanSummary(type)`) and the included-items copy live in
`shared/pricing.ts`. The home page, the server-rendered head and `llms.txt` quote the rates read from
listed inventory (`listedRates`), so a unit repriced in admin changes the headline with it; the FAQ,
the services page and the outreach copy quote the list prices, so reprice with a data fix rather
than only in the admin form. The first payment is the first
month's rent, a refundable deposit of one month's rent and the first month of the Service Plan when
taken (`firstPaymentBreakdown`); monthly billing starts 30 days later. Reefer
engine hours are included in the monthly rate; the per-hour billing path only applies to a unit that
has `engine_hour_rate` set, and none does.

A renter picks the Service Plan on the application (`rental_applications.service_plan`); the admin's
Create Rental dialog carries it onto the rental (`rentals.service_plan_monthly`, cents), where it
appears on the agreement, is collected for the first month with the first payment, and bills as its own
line on the monthly Stripe subscription. New columns ship in `server/schema-sync.ts`, which adds
them idempotently at startup (there is no migration runner in this deploy).

One-time production data fixes ship as code in `server/data-fixes.ts`. Each runs once per database
(keyed in `site_content`) and logs the unit numbers it touched.

## Private files

Renter documents, signed agreements, signatures and check-in photos are stored in Cloudinary as
`authenticated` files under random names. The database holds a reference, never a link
(`server/stored-file.ts`), and the browser opens them through `/api/files/<kind>/<id>`
(`server/private-files.ts`), which checks the session each time. Only trailer listing photos are public.

Files from before 2026-12-22 stay public, and open through the same links, until a start with
`MIGRATE_PRIVATE_FILES=true` moves them. Set it only when the release will not be rolled back: older
releases cannot open a moved file. `server/private-files-migration.ts` says how to undo the move.

An applicant can attach the insurance and authority certificates to the application. They are stored with
`documents.application_id` and no company, so only admins can open them; approval moves them to the company
and, with every needed one there, puts them straight on the review list. The certificate of authority is
needed only with an MC number (`requiredDocs` in `shared/documents.ts`). Once staff have reviewed a file
(`documents.reviewed_at`) only an admin can remove it; the renter adds a new version, which is reviewed again.

## Emails

Every email is a `Letter` (`server/email-letter.ts`), rendered as HTML and as plain text from the same raw
values. Add a block to the letter, not to one of the versions. Trailers are named with `formatUnitLabel`.

## Environment

See `.env.example`. Production requires `ADMIN_EMAIL` and `ADMIN_PASSWORD` to seed the first admin;
there is no default account. `EMAIL_FROM` sets the sending address (verify its domain in Resend first),
`EMAIL_REPLY_TO` where replies go, and `ADMIN_NOTIFY_EMAIL` who receives applications and alerts.

Admin addresses must be at a domain the business controls (`shared/admin-email.ts`). For any other,
password reset by email is refused, invites are refused, and the server prints a warning on every start;
`ADMIN_PASSWORD_RESET=true` is the way back in.

## Accounts

Signing up again with an address nobody confirmed replaces the earlier sign-up, unless something is on
the account. Unconfirmed accounts with nothing on them are removed `UNCONFIRMED_ACCOUNT_DAYS` days after
their last confirmation link ran out (`shared/account-rules.ts`, checked daily).
