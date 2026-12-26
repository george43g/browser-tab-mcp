import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What an app's built `dist/` contains, for the global-install contract. */
export interface BundleFacts {
  /** `file: specifier` for every import of an unpublished `@george43g/*` package. */
  workspaceImports: string[];
  /** Every `@modelcontextprotocol/*` package any chunk imports, statically or not. */
  sdkPackages: string[];
  /** Packages the bin loads before it runs a command: `cli.js`'s static import graph. */
  startupImports: string[];
  /** `file: symbols` for any dependency whose browser build was bundled. */
  browserBuilds: string[];
}

const STATIC_IMPORT = /^(?:import|export)\s(?:[^"';]*from\s*)?["']([^"']+)["']/gm;
const ANY_IMPORT = /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*["']([^"']+)["']/g;

const specifiers = (source: string, pattern: RegExp) =>
  [...source.matchAll(pattern)].map((match) => match[1] ?? "");

/** Read an app's `dist/`. Throws when there is none: build first. */
export function readBundle(dist: string): BundleFacts {
  const files = readdirSync(dist).filter((file) => file.endsWith(".js"));
  const source = new Map(files.map((file) => [file, readFileSync(join(dist, file), "utf8")]));

  const startup = new Set<string>();
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of specifiers(source.get(file) ?? "", STATIC_IMPORT)) {
      if (spec.startsWith("./")) walk(spec.slice(2));
      else startup.add(spec);
    }
  };
  walk("cli.js");

  const every = files.flatMap((file) =>
    specifiers(source.get(file) ?? "", ANY_IMPORT).map((spec) => ({ file, spec })),
  );
  return {
    workspaceImports: every
      .filter(({ spec }) => spec.startsWith("@george43g/"))
      .map(({ file, spec }) => `${file}: ${spec}`),
    sdkPackages: [
      ...new Set(
        every
          .filter(({ spec }) => spec.startsWith("@modelcontextprotocol/"))
          .map(({ spec }) => spec.split("/").slice(0, 2).join("/")),
      ),
    ],
    startupImports: [...startup],
    browserBuilds: files.flatMap((file) => {
      const hits = (source.get(file) ?? "").match(/\b[A-Za-z0-9$]+_browser\b/g);
      return hits ? [`${file}: ${[...new Set(hits)].join(", ")}`] : [];
    }),
  };
}
