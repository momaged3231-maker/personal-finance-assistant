import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// One-time isolated-environment setup (owner-run or agent-run once creds
// exist locally). Applies prototype-schema.sql chunk-by-chunk to the
// ISOLATED Supabase project via the Management API. Refuses the
// production project ref outright.
//
// Before running:
//  1. Create a NEW Supabase project in the dashboard (free tier is fine),
//     name it e.g. "sahby-android-prototype" — never reuse production.
//  2. Copy .env.prototype.example -> .env.prototype.local and fill:
//     SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ACCESS_TOKEN (PAT),
//     COOKIE_SIGNING_SECRET (any long random string for the test env).
//  3. node setup-prototype-env.mjs

const here = dirname(fileURLToPath(import.meta.url));
const PROD_REF = "twnmgfdkpkolgsriaili";

function loadEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=\s]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

const env = { ...loadEnvFile(join(here, ".env.prototype.local")), ...process.env };
const url = env.SUPABASE_URL || "";
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || "";
const pat = env.SUPABASE_ACCESS_TOKEN || "";
const ref = (url.match(/https:\/\/([^.]+)\.supabase\.co/) || [])[1] || "";

if (!ref || !serviceKey || !pat) {
  console.error("FAIL: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ACCESS_TOKEN مطلوبة في .env.prototype.local");
  process.exit(1);
}
if (ref === PROD_REF) {
  console.error("REFUSED: هذا هو مشروع الإنتاج. التهيئة مسموحة لمشروع اختبار معزول فقط.");
  process.exit(1);
}
console.log(`Target isolated project ref: ${ref}`);

const sql = readFileSync(join(here, "prototype-schema.sql"), "utf8");
const chunks = sql
  .split(/^-- @@/m)
  .map((c) => c.trim())
  .filter(Boolean)
  .map((c) => {
    const nl = c.indexOf("\n");
    return { name: c.slice(0, nl).trim(), body: c.slice(nl + 1).trim() };
  })
  .filter((c) => c.body.length > 0);

for (const chunk of chunks) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: chunk.body }),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`FAIL chunk ${chunk.name}: HTTP ${res.status} ${text.slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`applied: ${chunk.name}`);
}
console.log("PASS: isolated prototype schema applied");
console.log("Next: start the dev server against this env, then run prototype-live-test.mjs");
