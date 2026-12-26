import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Is this module the script Node was asked to run? Pass `import.meta.url`.
 *
 * A hand-built `file://${process.argv[1]}` looks equivalent and is not: it is
 * wrong for a path with a space or a symlink, and for every Windows path. The
 * script then does nothing and exits 0, so a check silently passes.
 * (`import.meta.main` needs Node 24.2; this repo supports 24.0.)
 */
export function isMain(url) {
  try {
    return (
      process.argv[1] !== undefined && url === pathToFileURL(realpathSync(process.argv[1])).href
    );
  } catch {
    return false;
  }
}
