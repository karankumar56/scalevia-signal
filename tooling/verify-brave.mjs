#!/usr/bin/env node
// One real Brave Search request, to confirm credentials work before a campaign
// depends on them. Costs a single request credit. Prints no part of the key and
// writes nothing to disk - Brave's plan terms do not grant rights to store the
// returned results, so this stays a terminal diagnostic.
//
//   node tooling/verify-brave.mjs "personal roofing contractors in Lahore"

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const keyFromEnvFile = () => {
  try {
    const text = readFileSync(resolve(process.cwd(), ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = /^BRAVE_API_KEY=(.*)$/.exec(line.trim());
      if (match?.[1]) return match[1].replaceAll(/^["']|["']$/g, "");
    }
  } catch {
    return null;
  }
  return null;
};

const key = process.env.BRAVE_API_KEY ?? keyFromEnvFile();
if (!key) {
  console.error("BRAVE_API_KEY is not set. Copy .env.example to .env and fill it in.");
  console.error("Get a key at https://api-dashboard.search.brave.com/app/keys");
  process.exit(1);
}

const query = process.argv[2] ?? "contractors in Lahore";
const url = new URL("https://api.search.brave.com/res/v1/web/search");
url.searchParams.set("q", query);
url.searchParams.set("count", "5");
url.searchParams.set("search_lang", "en");

const started = Date.now();
let response;
try {
  response = await fetch(url, {
    headers: { "X-Subscription-Token": key, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
} catch (error) {
  console.error(`Request never reached Brave: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

const elapsed = Date.now() - started;
if (!response.ok) {
  const guidance = {
    401: "Key rejected. Check it was copied complete and is active in the dashboard.",
    403: "Key is valid but this plan does not allow the endpoint. Confirm the Search plan is subscribed.",
    422: "Query rejected as invalid.",
    429: "Rate limited or credits exhausted.",
  };
  console.error(`HTTP ${response.status} in ${elapsed}ms`);
  if (guidance[response.status]) console.error(guidance[response.status]);
  const detail = await response.text();
  // Error bodies from Brave carry no secrets, but cap it anyway.
  console.error(detail.slice(0, 400));
  process.exit(1);
}

const payload = await response.json();
const results = payload?.web?.results ?? [];
console.log(`Brave Search OK - ${elapsed}ms, ${results.length} results for: ${query}`);
for (const result of results) {
  console.log(`  ${result.url}\n    ${result.title ?? ""}`);
}
if (results.length === 0) {
  console.log("  (no web results - a valid key can still return nothing for a query)");
}
