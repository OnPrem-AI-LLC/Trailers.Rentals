// npx tsx --test server/email-letter.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderLetter } from "./email-letter";

const { html, text } = renderLetter({
  title: "Test",
  name: "Pat O'Brien",
  blocks: [
    "First & second.",
    { rows: [["Trailer", "2014 Wabash Dry Van, unit 5221"], ["Pickup", null], false] },
    { heading: "Have ready:", list: ["<b>Certificate</b>"] },
    { quote: "Line one\nLine two" },
  ],
  button: { label: "Open", url: "https://example.test/a?b=1&c=2" },
  after: [{ small: "Fine print." }],
});

test("the text version says everything the HTML says, unescaped", () => {
  for (const part of ["Hi Pat O'Brien,", "First & second.", "Trailer: 2014 Wabash Dry Van, unit 5221", "- <b>Certificate</b>", "Line one\nLine two", "Open: https://example.test/a?b=1&c=2", "Fine print."]) {
    assert.ok(text.includes(part), part);
  }
});

test("the HTML version escapes every value", () => {
  assert.ok(html.includes("Hi Pat O&#39;Brien,"));
  assert.ok(html.includes("&lt;b&gt;Certificate&lt;/b&gt;"));
  assert.ok(html.includes('href="https://example.test/a?b=1&amp;c=2"'));
  assert.ok(!html.includes("<b>Certificate"));
});

test("a row without a value is left out of both", () => {
  assert.ok(!html.includes("Pickup") && !text.includes("Pickup"));
});
