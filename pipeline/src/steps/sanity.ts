// Sanity-Guard (KONZEPT 6.4): Abbruch ohne Schreiben bei offensichtlich kaputten Daten.
import {
  HAS_DATA,
  MARKET,
  RULES,
  type Fixture,
  type MatchdayPoints,
  type Player,
  type Team,
} from "@fm/core";
import { eventKey, type RoundEvent } from "./fixtures";

const MIN_TEAMS = 18;
const MATCHDAY_FIXTURES = MIN_TEAMS / 2;
/** Jeder Verein spielt an jedem Spieltag: 34 × 9 = 306 Spiele. */
const SEASON_FIXTURES = (RULES.matchdays * MIN_TEAMS) / 2;
/** So viel früher als bei Sofascore darf ein Anstoß höchstens liegen. */
const MAX_EARLIER_MS = 60 * 60_000;
const MIN_PLAYERS = 400;
const MIN_PLAYERS_WITH_MINUTES = 22;

export function sanityCheck(out: {
  teams: readonly Team[];
  players: readonly Player[];
  fixtures: readonly Fixture[];
  points: readonly MatchdayPoints[];
  rounds: readonly RoundEvent[];
  /** Erster Abruf der Spieldaten je Sofascore-Event. */
  dataSince: ReadonlyMap<number, string>;
  now: Date;
}): string[] {
  const errors: string[] = [];
  if (out.teams.length < MIN_TEAMS)
    errors.push(`nur ${out.teams.length} Vereine`);
  if (out.players.length < MIN_PLAYERS)
    errors.push(`nur ${out.players.length} Spieler`);
  // Ein leerer oder halber Spielplan ließe veröffentlichte Spieltage samt Punkten verschwinden.
  const fixtures = new Set(out.fixtures.map((f) => f.openligaMatchId)).size;
  if (fixtures !== SEASON_FIXTURES)
    errors.push(`${fixtures} statt ${SEASON_FIXTURES} Spiele im Spielplan`);
  errors.push(...scheduleErrors(out));
  for (const p of out.players) {
    if (p.price < MARKET.priceMin || p.price > MARKET.priceMax) {
      errors.push(
        `Preis ${p.price} von Spieler ${p.id} außerhalb [${MARKET.priceMin}, ${MARKET.priceMax}]`,
      );
    }
  }
  const played = new Map<number, number>();
  for (const md of out.points) {
    for (const pp of Object.values(md.players)) {
      if (pp.minutes > 0)
        played.set(pp.eventId, (played.get(pp.eventId) ?? 0) + 1);
    }
  }
  for (const f of out.fixtures) {
    if (f.status !== "finished" || f.sofascoreEventId === undefined) continue;
    if (!HAS_DATA.has(f.dataState)) continue;
    const n = played.get(f.sofascoreEventId) ?? 0;
    if (n < MIN_PLAYERS_WITH_MINUTES) {
      errors.push(
        `Spiel ${f.sofascoreEventId}: nur ${n} Spieler mit Einsatzminuten`,
      );
    }
  }
  return errors;
}

/**
 * Der Spielplan entscheidet über Sperren, Transferfenster und gewertete Spiele, und bei
 * OpenLigaDB kann ein Wert falsch sein. Widerspricht er sich selbst oder Sofascore, bleibt
 * der veröffentlichte Stand samt Sperren.
 */
function scheduleErrors({
  fixtures,
  rounds,
  dataSince,
  now,
}: {
  fixtures: readonly Fixture[];
  rounds: readonly RoundEvent[];
  dataSince: ReadonlyMap<number, string>;
  now: Date;
}): string[] {
  const errors: string[] = [];
  for (const matchday of new Set(fixtures.map((f) => f.matchday))) {
    const games = fixtures.filter((f) => f.matchday === matchday);
    const clubs = new Set(games.flatMap((f) => [f.homeTeamId, f.awayTeamId]));
    if (games.length !== MATCHDAY_FIXTURES || clubs.size !== MIN_TEAMS)
      errors.push(
        `Spieltag ${matchday}: ${games.length} Spiele mit ${clubs.size} Vereinen`,
      );
  }
  // Nach Paarung statt Event-ID: Für ein verlegtes Spiel kann Sofascore zwei Events führen.
  const byPairing = new Map(
    fixtures.map((f) => [eventKey(f.matchday, f.homeTeamId, f.awayTeamId), f]),
  );
  for (const e of rounds) {
    const f = byPairing.get(eventKey(e.matchday, e.homeTeamId, e.awayTeamId));
    if (!f) {
      errors.push(
        `Spiel ${e.id} (Sofascore, Spieltag ${e.matchday}) fehlt im Spielplan`,
      );
      continue;
    }
    if (Date.parse(e.startUtc) - Date.parse(f.kickoffUtc) > MAX_EARLIER_MS)
      errors.push(
        `Spiel ${e.id}: Anstoß ${f.kickoffUtc}, laut Sofascore erst ${e.startUtc}`,
      );
  }
  for (const f of fixtures) {
    const kickoff = Date.parse(f.kickoffUtc);
    const since =
      f.sofascoreEventId === undefined
        ? undefined
        : dataSince.get(f.sofascoreEventId);
    if (since !== undefined && kickoff > Date.parse(since))
      errors.push(
        `Spiel ${f.sofascoreEventId}: Anstoß ${f.kickoffUtc}, Spieldaten schon vom ${since}`,
      );
    else if (f.status === "finished" && kickoff > now.getTime())
      errors.push(
        `Spiel ${f.openligaMatchId}: beendet, Anstoß aber erst ${f.kickoffUtc}`,
      );
  }
  return errors;
}
