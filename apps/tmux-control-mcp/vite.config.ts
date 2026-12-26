import { builtinModules, createRequire } from "node:module";
import { resolve } from "node:path";
import { buildDefines } from "@george43g/build-config";
import banner from "rollup-plugin-banner2";
import { defineConfig } from "vite";

const require = createRequire(import.meta.url);
const { version } = require("./package.json") as { version: string };

/**
 * Vite library-mode build with two entry points.
 *
 *   src/index.ts       → dist/index.js   (library — runMcpServer/callMcpTool exports;
 *                                          also runnable directly: stress harness spawns it)
 *   src/cli.ts         → dist/cli.js     (the SINGLE BIN — subcommands: mcp/tui/doctor/repl/...)
 *
 * Bin shebang is added only to dist/cli.js. dist/index.js is a library
 * file (no shebang); it's still directly invokable via `node dist/index.js`
 * which is how the stress harness uses it.
 *
 * The TUI is loaded by cli.ts via dynamic `await import("./tui/index.js")` —
 * vite will chunk it into dist/ automatically; it does NOT need to be a bin.
 *
 * Externals: npm runtime deps stay an `import`, resolved by Node at run time.
 * `@george43g/*` bundles inline, as in browser-tab: the workspace packages are
 * not published, so the bin must carry them.
 */
export default defineConfig({
  /**
   * THIS IS A NODE BUILD — never take a dependency's browser build.
   *
   * Vite's default `mainFields` leads with `"browser"` and its default
   * `conditions` include `"browser"`, both aimed at web output. That default
   * silently swapped `picocolors` for `picocolors.browser.js`, whose every
   * colour function is `String` — so `color.green/bold/dim/red` became
   * identities and the shipped bin lost its entire visual hierarchy while the
   * source path (tsx, vitest) stayed colourful. Nothing failed; the colours
   * just weren't there.
   *
   * These two lines pin resolution to what Node itself does. The behavioural
   * guard in `tests/bundle.build-output.test.ts` is the real defence — this
   * class of defect swaps ANY dep for its browser build with no error.
   */
  resolve: {
    mainFields: ["module", "jsnext:main", "jsnext"],
    conditions: ["node", "import", "module", "default"],
  },
  // Build identity, substituted at compile time. `src/meta.ts` reads these.
  define: buildDefines(version),
  build: {
    target: "node22",
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: {
      entry: {
        index: resolve(import.meta.dirname, "src/index.ts"),
        cli: resolve(import.meta.dirname, "src/cli.ts"),
      },
      formats: ["es"],
    },
    rollupOptions: {
      external: [
        ...builtinModules,
        ...builtinModules.map((m) => `node:${m}`),
        // @george43g/* bundles inline: the workspace packages are not published, and
        // a bin with one file to load starts faster.
        /^@modelcontextprotocol\//,
        "commander",
        "fullscreen-ink",
        "ink",
        "react",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "zod",
      ],
      // The kit's entry re-exports its MCP transports, and importing the MCP SDK
      // takes ~100 ms. Marking the kits side-effect free lets the bundler keep
      // them in the `mcp` chunk, so `list` never loads them.
      treeshake: { moduleSideEffects: (id) => !/[\\/]@george43g[\\/]/.test(id) },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "[name]-[hash].js",
      },
      plugins: [
        banner((chunk) => {
          // Shebang on the single bin entry only.
          if (chunk.name === "cli") return "#!/usr/bin/env node\n";
          return undefined;
        }),
      ],
    },
  },
});
