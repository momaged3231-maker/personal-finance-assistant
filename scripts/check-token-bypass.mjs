// Token-bypass lint (tinte-style gate from the GitHub research):
// fail when components hardcode hex colors instead of design tokens.
// Brand-exception files (official Google "G" mark) and the layout
// themeColor metadata line are allowlisted explicitly.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "components"];
const ALLOW_FILES = new Set(["components/GoogleAuthButton.tsx"]);
const ALLOW_LINE = /themeColor/;
const HEX = /#[0-9A-Fa-f]{6}\b/g;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.tsx$/.test(name)) yield full;
  }
}

let violations = 0;
for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, file).replaceAll("\\", "/");
    if (ALLOW_FILES.has(rel)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (ALLOW_LINE.test(line)) return;
      const hits = line.match(HEX);
      if (hits) {
        violations += 1;
        console.log(`TOKEN_BYPASS ${rel}:${i + 1} ${hits.join(" ")}`);
      }
    });
  }
}

if (violations > 0) {
  console.error(`\n${violations} token bypass(es). Use design tokens (see design-system/sahby/tokens.json) instead of raw hex.`);
  process.exit(1);
}
console.log("token lint clean: no hardcoded hex in app/components");
