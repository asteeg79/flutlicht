// Voraussichtliche Ausfälle (KONZEPT 2.3): verletzt, gesperrt oder fraglich für das
// nächste Spiel des Vereins, abgelesen an seinem letzten Spiel. Keine eigenen Abrufe:
// Ausfälle stehen in den gespeicherten Aufstellungen, Karten in den Punkten.
import { SCORING } from "./config/scoring";
import { HAS_DATA } from "./matchday";
import type { Availability, Fixture, MatchdayPoints } from "./schemas/data";
import type { MissingPlayer } from "./sofascore";

/** Jede fünfte Gelbe Karte sperrt für ein Spiel. */
const YELLOWS_PER_BAN = 5;

const YELLOW = new Set([SCORING.yellow, SCORING.yellow + SCORING.red]);

/** Fällt der Spieler nach den Karten dieses Spieltags im nächsten Spiel aus? */
function bannedByCards(
  id: number,
  matchday: number,
  points: readonly MatchdayPoints[],
): boolean {
  const cards = (md: MatchdayPoints) => md.players[id]?.parts.cards ?? 0;
  const last = points.find((md) => md.matchday === matchday);
  if (!last || cards(last) === 0) return false;
  if (cards(last) !== SCORING.yellow) return true;
  const yellows = points.filter(
    (md) => md.matchday <= matchday && YELLOW.has(cards(md)),
  ).length;
  return yellows % YELLOWS_PER_BAN === 0;
}

/** Gemeldeter Ausfall, bezogen auf den Tag des nächsten Spiels. */
function reported(
  m: MissingPlayer,
  nextKickoff: string,
): Availability["kind"] | null {
  const lasts =
    m.until !== null && m.until.slice(0, 10) > nextKickoff.slice(0, 10);
  if (m.suspended) return lasts ? "suspended" : null;
  return m.type === "missing" && lasts ? "injured" : "doubtful";
}

/**
 * Letztes Spiel mit Daten und das nächste danach (`games` nach Anstoß sortiert).
 * null, wenn das nächste schon läuft oder seine Daten noch fehlen: Dann ist die
 * Meldung aus dem letzten Spiel überholt.
 */
function lastAndNext(
  games: readonly Fixture[],
): { last: Fixture; next: Fixture } | null {
  const last = games.findLast((f) => HAS_DATA.has(f.dataState));
  if (!last) return null;
  const next = games
    .slice(games.indexOf(last) + 1)
    .find((f) => f.status !== "postponed");
  return next?.status === "scheduled" ? { last, next } : null;
}

/**
 * Markierung je Spieler. `missing` liefert die gemeldeten Ausfälle je Spiel; fehlt ein
 * Spiel (Admin-Nachtrag), zählen nur die Karten.
 */
export function playerAvailability(
  players: readonly { id: number; teamId: number; active: boolean }[],
  fixtures: readonly Fixture[],
  points: readonly MatchdayPoints[],
  missing: ReadonlyMap<number, readonly MissingPlayer[]>,
): Map<number, Availability> {
  const out = new Map<number, Availability>();
  const byKickoff = [...fixtures].sort(
    (a, b) => Date.parse(a.kickoffUtc) - Date.parse(b.kickoffUtc),
  );
  for (const teamId of new Set(players.map((p) => p.teamId))) {
    const games = lastAndNext(
      byKickoff.filter(
        (f) => f.homeTeamId === teamId || f.awayTeamId === teamId,
      ),
    );
    if (!games) continue;
    const { matchday, sofascoreEventId } = games.last;
    const list = new Map(
      (missing.get(sofascoreEventId ?? -1) ?? []).map((m) => [m.playerId, m]),
    );
    for (const p of players) {
      if (p.teamId !== teamId || !p.active) continue;
      const m = list.get(p.id);
      const kind = bannedByCards(p.id, matchday, points)
        ? "suspended"
        : m && reported(m, games.next.kickoffUtc);
      if (kind) out.set(p.id, { kind, matchday });
    }
  }
  return out;
}

/** Fällt voraussichtlich aus: verletzt oder gesperrt; „fraglich“ zählt nicht dazu. */
export function isOut(p: { availability?: Availability | undefined }): boolean {
  return p.availability !== undefined && p.availability.kind !== "doubtful";
}
