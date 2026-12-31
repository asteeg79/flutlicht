import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { testEnv } from "../playwright.config";

/** Ruft e2e/seed.ts gegen den Storage des Testlaufs auf. */
export function seed(...args: string[]) {
  execFileSync(process.execPath, ["--import", "tsx", "e2e/seed.ts", ...args], {
    cwd: join(__dirname, ".."),
    env: { ...process.env, ...testEnv },
    stdio: "inherit",
  });
}
