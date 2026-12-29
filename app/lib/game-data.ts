// Die Fußballwelt aus data/ (KONZEPT 6.3): per statischem import gebündelt,
// beim Build mit den core-Schemas geprüft (lib/check-data.ts) und hier bewusst nicht noch
// einmal: Das liefe bei jedem Kaltstart. Nur serverseitig verwenden.
import "server-only";
import { finalizedAt, playerStats, type Fixture } from "@fm/core";
import fixtures from "@/generated/data/fixtures.json";
import history from "@/generated/data/market/history.json";
import meta from "@/generated/data/meta.json";
import reviewManual from "@/generated/data/review/manual-needed.json";
import reviewMapping from "@/generated/data/review/mapping.json";
import reviewValues from "@/generated/data/review/missing-values.json";
import players from "@/generated/data/players.json";
import points from "@/generated/data/points.json";
import season from "@/generated/data/season.json";
import teams from "@/generated/data/teams.json";
import type { CheckedData, DataFiles } from "@/lib/check-data";

// Aus dem JSON leitet TypeScript nur grobe Typen ab (Position als string); der Build hat
// geprüft, dass die Dateien zu DataFiles passen.
const files: CheckedData = {
  "season.json": season,
  "teams.json": teams,
  "players.json": players,
  "fixtures.json": fixtures,
  "points.json": points,
  "market/history.json": history,
  "meta.json": meta,
  "review/mapping.json": reviewMapping,
  "review/missing-values.json": reviewValues,
  "review/manual-needed.json": reviewManual,
} satisfies Record<keyof DataFiles, unknown> as unknown as DataFiles;

export const gameData = {
  season: files["season.json"],
  teams: files["teams.json"],
  players: files["players.json"],
  fixtures: files["fixtures.json"],
  points: files["points.json"],
  history: files["market/history.json"],
  meta: files["meta.json"],
  review: {
    mapping: files["review/mapping.json"],
    missingValues: files["review/missing-values.json"],
    manualNeeded: files["review/manual-needed.json"],
  },
};

// Einmal je Deployment abgeleitet: gameData ändert sich zur Laufzeit nicht.
export const playerById = new Map(gameData.players.map((p) => [p.id, p]));
export const teamById = new Map(gameData.teams.map((t) => [t.id, t]));
export const positionById = new Map(
  gameData.players.map((p) => [p.id, p.position]),
);
export const statsById = playerStats(gameData.points);

/** Finalisierte Spieltage → Zeitpunkt der Finalisierung (core/finalizedAt). */
export function finals(): Map<number, Date> {
  return finalizedAt(gameData.points);
}

/** Gegner aus Sicht von `teamId` mit Heim/Auswärts: „Bayern (H)“. */
export function opponentLabel(
  f: Pick<Fixture, "homeTeamId" | "awayTeamId">,
  teamId: number,
): string {
  const home = f.homeTeamId === teamId;
  const other = teamById.get(home ? f.awayTeamId : f.homeTeamId);
  return `${other?.shortName ?? ""} (${home ? "H" : "A"})`;
}
