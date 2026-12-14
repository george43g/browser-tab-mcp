/**
 * Copy the app's own skill into dist/ so npm and the .mcpb carry it.
 *
 * Vite empties dist/ first, so this runs after `vite build`. The folder is
 * outside the app, and turbo will replay a stale dist/ unless the build
 * task lists it as an input.
 */

import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(appRoot, "../..");
const from = path.join(repoRoot, "skills", "tmux-control");
const to = path.join(appRoot, "dist", "skills", "tmux-control");

if (!existsSync(from)) {
  process.stderr.write(
    `copy-app-skill: ${from} is missing; leaving dist without that skill. An owner may delete it.\n`,
  );
  process.exit(0);
}

mkdirSync(path.dirname(to), { recursive: true });
cpSync(from, to, { recursive: true });
