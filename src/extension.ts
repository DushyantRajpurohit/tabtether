import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir } from "./config.js";

/** The extension folder shipped inside the npm package (next to dist/). */
export function bundledExtensionDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
}

/** Where `tabtether extension` puts the extension. Fixed, so updates land where Chrome already looks. */
export function installedExtensionDir(): string {
  return join(configDir(), "extension");
}

function manifestVersion(dir: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/**
 * Copies the bundled extension to ~/.tabtether/extension, replacing an older copy.
 * Returns what happened so the CLI can print the right next steps.
 */
export function installExtension(): { dir: string; version?: string; previous?: string } {
  const src = bundledExtensionDir();
  if (!existsSync(join(src, "manifest.json"))) {
    throw new Error(`The extension is missing from this install (looked in ${src}).`);
  }
  const dir = installedExtensionDir();
  const previous = manifestVersion(dir);
  rmSync(dir, { recursive: true, force: true });
  cpSync(src, dir, { recursive: true });
  return { dir, version: manifestVersion(dir), previous };
}
