import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

// Gate 0 evidence: the bundled mobile UI must contain NO server secrets.
// Scans dist/ for credential-shaped strings. google-services.json is a
// public client config (not a secret) and is intentionally not scanned.
const dist = join(process.cwd(), "dist");
if (!existsSync(dist)) {
  console.error("FAIL: dist/ not found — build first (npm run build)");
  process.exit(1);
}

const PATTERNS = [
  { name: "supabase service role", re: /SUPABASE_SERVICE_ROLE|service_role\s*[:=]/i },
  { name: "cookie signing secret", re: /COOKIE_SIGNING_SECRET/i },
  { name: "openai-style key", re: /sk-[A-Za-z0-9_-]{20,}/ },
  { name: "jwt eyJ", re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./ },
  { name: "private key block", re: /BEGIN (RSA |EC )?PRIVATE KEY/ },
  { name: "api key env assignment", re: /(OPENAI|ANTHROPIC|GROQ|OPENROUTER)_API_KEY\s*[:=]/ },
];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else {
      const content = readFileSync(full, "utf8");
      for (const p of PATTERNS) {
        if (p.re.test(content)) {
          console.error(`FAIL: ${p.name} found in ${full}`);
          process.exitCode = 1;
        }
      }
    }
  }
}

walk(dist);
if (!process.exitCode) {
  console.log("PASS: no server secrets found in mobile dist bundle");
} else {
  process.exit(1);
}
