import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkData } from "@/lib/check-data";

const APP = fileURLToPath(new URL("..", import.meta.url));
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fm-check-"));
  await cp(path.join(APP, "generated/data"), dir, { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function edit(file: string, change: (data: never) => void) {
  const data = JSON.parse(await readFile(path.join(dir, file), "utf8"));
  change(data as never);
  await writeFile(path.join(dir, file), JSON.stringify(data));
}

describe("checkData: Spieldaten beim Build prüfen", () => {
  it("die aktuellen Daten sind gültig", async () => {
    await expect(checkData(dir)).resolves.toBeUndefined();
  });

  it("bricht bei einem ungültigen Wert ab und nennt die Datei", async () => {
    await edit("players.json", (players: { position: string }[]) => {
      players[0]!.position = "XX";
    });
    await expect(checkData(dir)).rejects.toThrow("players.json");
  });

  it("bricht bei einem fehlenden Feld in den Punkten ab", async () => {
    await edit("points.json", (points: { status?: string }[]) => {
      delete points[0]!.status;
    });
    await expect(checkData(dir)).rejects.toThrow("points.json");
  });

  it("bricht ab, wenn eine Datei fehlt", async () => {
    await rm(path.join(dir, "review/mapping.json"));
    await expect(checkData(dir)).rejects.toThrow("review/mapping.json");
  });
});

describe("Build-Schritt", () => {
  // Zur Laufzeit prüft niemand mehr: Fällt der Schritt weg, kämen kaputte Daten live.
  it("steht im Build vor `next build` und nach dem Kopieren der Daten", async () => {
    const { scripts } = JSON.parse(
      await readFile(path.join(APP, "package.json"), "utf8"),
    );
    const steps = scripts.build.split(" && ");
    const check = steps.indexOf("tsx scripts/check-data.mts");
    expect(check).toBeGreaterThan(
      steps.indexOf("node ../scripts/stage-data.mjs"),
    );
    expect(check).toBeLessThan(steps.indexOf("next build"));
  });

  it("endet bei ungültigen Daten mit einem Fehler, sonst erfolgreich", async () => {
    const run = promisify(execFile);
    const tsx = path.join(APP, "node_modules/.bin/tsx");
    const script = path.join(APP, "scripts/check-data.mts");
    await expect(run(tsx, [script, dir])).resolves.toMatchObject({
      stdout: expect.stringContaining("Spieldaten geprüft"),
    });
    await writeFile(path.join(dir, "teams.json"), "[{}]");
    await expect(run(tsx, [script, dir])).rejects.toMatchObject({ code: 1 });
  });
});
