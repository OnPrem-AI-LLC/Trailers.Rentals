/**
 * One description of an email, rendered as HTML and as plain text, so the text
 * version can never leave out something the HTML says. Values are given raw:
 * escaping happens here, and only in the HTML.
 */

import { COMPANY } from "@shared/constants";

export type Row = readonly [label: string, value: string | null | undefined];

export type Block =
  | string // a paragraph
  | { strong: string }
  | { small: string }
  /** Rows without a value are left out. */
  | { rows: readonly (Row | null | undefined | false)[] }
  | { heading: string; list: readonly string[] }
  /** Somebody else's words; line breaks are kept. */
  | { heading?: string; quote: string }
  | { heading: string; box: readonly string[] };

type Blocks = readonly (Block | null | undefined | false)[];

export interface Letter {
  title: string;
  accent?: string;
  /** "Hi <name>," is added when set. */
  name?: string;
  blocks: Blocks;
  /** The one thing to do next. */
  button?: { label: string; url: string };
  /** Shown under the button. */
  after?: Blocks;
}

export function esc(str: string | null | undefined): string {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function present<T>(items: readonly (T | null | undefined | false)[]): T[] {
  return items.filter((i): i is T => !!i);
}

function presentRows(rows: readonly (Row | null | undefined | false)[]): [string, string][] {
  return present(rows).filter((r): r is [string, string] => !!r[1]);
}

const MUTED = "color: #64748b; font-size: 13px;";

function blockHtml(b: Block): string {
  if (typeof b === "string") return `<p>${esc(b)}</p>`;
  if ("strong" in b) return `<p><strong>${esc(b.strong)}</strong></p>`;
  if ("small" in b) return `<p style="${MUTED}">${esc(b.small)}</p>`;
  if ("rows" in b) {
    const rows = presentRows(b.rows).map(([k, v]) =>
      `<tr><td style="padding: 6px 12px 6px 0; color: #64748b; vertical-align: top; width: 40%;">${esc(k)}</td><td style="padding: 6px 0; font-weight: bold; white-space: pre-line;">${esc(v)}</td></tr>`);
    return rows.length ? `<table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">${rows.join("")}</table>` : "";
  }
  if ("list" in b) {
    return `<p style="margin-bottom: 4px;"><strong>${esc(b.heading)}</strong></p><ul style="margin: 0 0 16px; padding-left: 20px; line-height: 1.8;">${b.list.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
  }
  if ("quote" in b) {
    return `<div style="background: #f8fafc; border-left: 4px solid #e63946; padding: 16px 20px; margin: 20px 0; border-radius: 0 8px 8px 0;">${b.heading ? `<p style="margin: 0 0 6px;"><strong>${esc(b.heading)}</strong></p>` : ""}<p style="margin: 0; white-space: pre-line;">${esc(b.quote)}</p></div>`;
  }
  return `<div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; margin: 20px 0; font-size: 14px; color: #1e293b; line-height: 1.6;"><p style="margin: 0 0 8px;"><strong>${esc(b.heading)}</strong></p>${b.box.map((p) => `<p style="margin: 0 0 8px; white-space: pre-line;">${esc(p)}</p>`).join("")}</div>`;
}

function blockText(b: Block): string {
  if (typeof b === "string") return b;
  if ("strong" in b) return b.strong;
  if ("small" in b) return b.small;
  if ("rows" in b) return presentRows(b.rows).map(([k, v]) => `${k}: ${v}`).join("\n");
  if ("list" in b) return [b.heading, ...b.list.map((i) => `- ${i}`)].join("\n");
  if ("quote" in b) return [b.heading, b.quote].filter(Boolean).join("\n");
  return [b.heading, ...b.box].join("\n");
}

export function renderLetter(letter: Letter): { html: string; text: string } {
  const { title, accent = "#e63946", name, button } = letter;
  const blocks = present(letter.blocks);
  const after = present(letter.after ?? []);
  const greeting = name !== undefined ? `Hi ${name.trim() || "there"},` : null;
  const url = button && esc(button.url);

  const html = `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
  <div style="background: #1a0a0c; padding: 20px 30px; border-radius: 8px 8px 0 0;">
    <h1 style="color: ${accent}; margin: 0; font-size: 20px;">${esc(title)}</h1>
    <p style="color: #94a3b8; margin: 6px 0 0;">Deluxe Logistics Equipment Rental</p>
  </div>
  <div style="background: #fff; padding: 30px; border: 1px solid #e2e8f0; border-radius: 0 0 8px 8px;">
    ${[
      ...(greeting ? [`<p>${esc(greeting)}</p>`] : []),
      ...blocks.map(blockHtml),
      ...(button ? [
        `<p><a href="${url}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px;">${esc(button.label)}</a></p>`,
        `<p style="${MUTED}">Or copy and paste: <a href="${url}" style="color: #e63946; word-break: break-all;">${url}</a></p>`,
      ] : []),
      ...after.map(blockHtml),
    ].join("\n    ")}
    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
    <p style="${MUTED}">
      <strong>${esc(COMPANY.name)}</strong><br/>
      Mailing address: ${esc(COMPANY.fullAddress)}<br/>
      <a href="mailto:${COMPANY.email}">${COMPANY.email}</a>
    </p>
  </div>
</div>`;

  const text = [
    ...(greeting ? [greeting] : []),
    ...blocks.map(blockText),
    ...(button ? [`${button.label}: ${button.url}`] : []),
    ...after.map(blockText),
    `${COMPANY.name}\nMailing address: ${COMPANY.fullAddress}\n${COMPANY.email}`,
  ].filter(Boolean).join("\n\n");

  return { html, text };
}
