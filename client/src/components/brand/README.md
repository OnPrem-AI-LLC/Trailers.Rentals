# Brand pieces: door lettering

A trucking company's hand-lettered cab door and printed rate card. Cream paper,
maroon paint, brass pinstripes, square corners. No soft shadows, pills,
gradients, thin grey text or dark mode.

```tsx
import { Band, Panel, RentButton } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell"; // separate file: it pulls in the header
```

| Piece | Use |
| --- | --- |
| `PageShell` | `<PageShell width="narrow">...</PageShell>` header, column, footer (`narrow`, `medium`, `wide`; `footer={false}`) |
| `PageTitle` | `<PageTitle title="Your rentals" kicker={...} lead="..." actions={<Button />} />` the h1 of every inner page |
| `SectionHeading` | `<SectionHeading title="Pick your trailer" lead="..." />` centred between double rules, or ruled above and below when the title is too long for one line |
| `PinstripeRule` | `<PinstripeRule className="my-6" />` thick and thin rule |
| `Band` | `<Band id="how">...</Band>` full-width maroon band with brass edges |
| `PricePlate` | `<PricePlate label="Reefers" price="$1,790" per="a month, flat" note="..." action={<RentButton />} />` |
| `RentButton` | `<RentButton href="/apply/1" size="xl" className="w-full">Rent this trailer</RentButton>` a link; `tone="gold"` for always gold |
| `UnitTag` | `<UnitTag unit={trailer.unitNumber} />` stencilled number; nothing when null |
| `RateLine` | `<dl><RateLine label="Reefers">$1,790 a month</RateLine></dl>` dotted leader row |
| `Panel` | `<Panel title="Company" action={<Badge />}>...</Panel>` bordered paper panel for forms and admin |
| `Notice` | `<Notice tone="warning" title="Sign the agreement">...</Notice>` `success` `warning` `danger` `info` `plain` |
| `BackLink` | `<BackLink href="/dashboard">Back to dashboard</BackLink>` the way back, in a PageTitle's `kicker` |
| `CallTheYard` | `<CallTheYard />` the phone number; nothing while `COMPANY.phone` is empty |
| `SectionLink` | `<SectionLink href="/#trailers">` a Link that scrolls to a section from any page |

## Buttons and tags (components/ui)

- `<Button variant="rent">` for the action that rents (submit buttons); `size="lg"` or `"xl"`. `rent-gold` is always gold.
- `default` solid maroon with a fine keyline, `outline`, `secondary`, `ghost`, `link`, `destructive` for everything else. Never two `rent` buttons for one trailer.
- A link that looks like a button: `<Button asChild><Link href="...">Text</Link></Button>`, not a button inside a link.
- Do not add `text-xs`/`text-sm` to a Button or Badge: League Gothic is condensed and needs its set size.
- `<Badge variant="success | warning | info | destructive | secondary | outline">` for statuses.

## Type

- `font-display` Alfa Slab One: h1, h2 (automatic) and prices. One weight, so never add `font-bold` or `font-black`.
- `font-label` League Gothic: use `className="lettering text-2xl"` for labels and small headings. 18px (`text-lg`) or larger.
- `font-stencil` unit numbers only. `font-script` one accent word on the whole page.
- Body is Libre Franklin at medium weight. 15px or larger for sentences.

## Colour tokens

- Surface: `bg-background` cream, `bg-card` light paper, `bg-secondary`/`bg-muted` tan, `bg-accent` hover.
- Text: `text-foreground`, `text-muted-foreground` (passes on every paper tone at full strength; do not add `/60`), `text-heading` maroon.
- Lines: `border-border` quiet, `border-primary` strong, `border-brass`, `border-input` fields.
- Status: `text-success bg-success-soft`, the same for `warning`, `info` and `danger` (`text-destructive bg-danger-soft`).
- Paint that never changes with the surface: `maroon`, `cream`, `ink`, `brass`, `gold`, `gilt`. Gilt and brass lettering belongs on maroon only.
- Inside `Band` the surface tokens turn over: `bg-primary` is gold, `text-heading` gilt, `text-muted-foreground` pale cream. Add `className="paper"` to a cream box inside a band to turn them back (`Panel` and `PricePlate` already do).
