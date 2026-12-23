// npx tsx --test shared/header-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GUIDE_LIST } from "./guides";
import { showsRentButton } from "./header-rules";

const PUBLIC = ["/", "/reefer-rental", "/dry-van-rental", "/trailers/:id", "/jobs", "/services", "/legal"];

test("every route in App.tsx: the button is on the public pages and nowhere else", () => {
  const routes = Array.from(readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8").matchAll(/<Route path="([^"]+)"/g), (m) => m[1]);
  assert.ok(routes.length > 30);
  for (const route of routes) assert.equal(showsRentButton(route), PUBLIC.includes(route), route);
  for (const { path } of GUIDE_LIST) assert.equal(showsRentButton(path), true, path);
});

test("whole path segments only", () => {
  for (const path of ["/dashboardx", "/administrators", "/application-guide"]) assert.equal(showsRentButton(path), true, path);
});
