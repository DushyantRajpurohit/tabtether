import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 47821;

export function configDir(): string {
  return process.env.TABTETHER_HOME ?? join(homedir(), ".tabtether");
}

export function getPort(argv: string[]): number {
  const flag = argv.indexOf("--port");
  const raw = flag >= 0 ? argv[flag + 1] : process.env.TABTETHER_PORT;
  const port = raw ? Number(raw) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

/** The pairing token the extension must present. Created once, kept in ~/.tabtether/token. */
export function loadOrCreateToken(): string {
  if (process.env.TABTETHER_TOKEN) return process.env.TABTETHER_TOKEN;
  const dir = configDir();
  const file = join(dir, "token");
  if (existsSync(file)) {
    const token = readFileSync(file, "utf8").trim();
    if (token.length >= 16) return token;
  }
  mkdirSync(dir, { recursive: true });
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows ignores POSIX modes; the file lives in the user's profile.
  }
  return token;
}
