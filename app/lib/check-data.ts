// Prüft die Spieldaten in app/generated/data gegen die core-Schemas. Läuft einmal je Build
// (scripts/check-data.mts): Die Daten sind fest im Deployment, eine erneute Prüfung bei
// jedem Kaltstart fände nichts Neues und kostete nur CPU-Zeit. lib/game-data.ts übernimmt
// von hier nur die Typen.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  Fixtures,
  ManualNeeded,
  MappingReview,
  MarketHistory,
  MatchdayPoints,
  Meta,
  MissingValues,
  Players,
  Season,
  Teams,
} from "@fm/core";

const FILES = {
  "season.json": Season,
  "teams.json": Teams,
  "players.json": Players,
  "fixtures.json": Fixtures,
  "points.json": z.array(MatchdayPoints),
  "market/history.json": MarketHistory,
  "meta.json": Meta,
  "review/mapping.json": MappingReview,
  "review/missing-values.json": MissingValues,
  "review/manual-needed.json": ManualNeeded,
};
type Files = typeof FILES;

/** So liegen die Dateien im Deployment. */
export type DataFiles = { [F in keyof Files]: z.input<Files[F]> };
/** So rechnet die App damit. Ändert ein Schema Werte beim Lesen (etwa `default`), passt DataFiles nicht mehr dazu: Typfehler in lib/game-data.ts. */
export type CheckedData = { [F in keyof Files]: z.output<Files[F]> };

/** Wirft mit Dateinamen, wenn eine Datei fehlt oder nicht zum Schema passt. */
export async function checkData(dir: string): Promise<void> {
  for (const [file, schema] of Object.entries(FILES)) {
    try {
      schema.parse(JSON.parse(await readFile(path.join(dir, file), "utf8")));
    } catch (err) {
      throw new Error(`Spieldaten ungültig: ${file}`, { cause: err });
    }
  }
}
