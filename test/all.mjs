// Runs the test files at the same time (each uses its own port and profile) and prints each one's output.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const run = (file) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [join(here, file)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      console.log(`${file}: ${code === 0 ? "passed" : "FAILED"}\n${out}`);
      done(code === 0);
    });
  });
const ok = await Promise.all(["e2e.mjs", "reconnect.mjs"].map(run));
process.exitCode = ok.every(Boolean) ? 0 : 1;
