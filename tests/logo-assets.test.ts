import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

test("brand assets: logo + favicon set exists and is wired (layout, manifest, navbar)", () => {
  for (const rel of [
    "public/logo.svg",
    "public/favicon.ico",
    "public/favicon-16.png",
    "public/favicon-32.png",
    "public/apple-touch-icon.png",
    "public/icon-192.png",
    "public/icon-512.png",
    "public/icon-maskable-512.png",
    "public/manifest.webmanifest",
    "scripts/export-logo.py",
  ]) {
    assert.equal(existsSync(join(root, rel)), true, rel);
    assert.equal(statSync(join(root, rel)).size > 0, true, rel + " non-empty");
  }

  const svg = readFileSync(join(root, "public/logo.svg"), "utf8");
  assert.equal(svg.includes("#0E5C43"), true, "deep-green brand tile");
  assert.equal(svg.includes("#A9812F"), true, "gold coin");
  assert.equal(svg.includes("#FFFDF8"), true, "ivory bubble");

  const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
  assert.equal(layout.includes("/favicon.ico"), true);
  assert.equal(layout.includes("/apple-touch-icon.png"), true);
  assert.equal(layout.includes("/logo.svg"), true);

  const manifest = readFileSync(join(root, "public/manifest.webmanifest"), "utf8");
  const parsed = JSON.parse(manifest) as { icons?: Array<{ src: string }>; theme_color?: string };
  assert.equal(parsed.theme_color, "#0E5C43");
  assert.equal((parsed.icons || []).some((i) => i.src === "/icon-maskable-512.png"), true);

  const nav = readFileSync(join(root, "components/Navbar.tsx"), "utf8");
  assert.equal(nav.includes('src="/logo.svg"'), true, "navbar shows the real logo");
});
