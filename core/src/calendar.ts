// Spieltags-Kalender (KONZEPT 2.1, 2.5, 2.6): beantwortet aus Spielplan und
// Finalisierungen alle Zeitfragen eines Spieltags. Maßgeblich ist die aktuelle
// Anstoßzeit laut fixtures.json.
import { RULES } from "./config/rules";
import type { Fixture, MatchdayPoints, Player } from "./schemas/data";
import type { TransferWindow } from "./transfers";

const DAY_MS = 24 * 60 * 60 * 1000;

export type CalendarFixture = Pick<
  Fixture,
  | "matchday"
  | "kickoffUtc"
  | "lockKickoffUtc"
  | "homeTeamId"
  | "awayTeamId"
  | "status"
>;

export interface NextLock<F extends CalendarFixture = Fixture> {
  fixture: F;
  at: Date;
  /** Einige Spiele des Spieltags sind schon gesperrt („Nächste fixiert in“). */
  running: boolean;
}

export interface MatchdayCalendar<F extends CalendarFixture = Fixture> {
  /** Aktueller Spieltag: der kleinste, der noch nicht final ist (2.1). null nach dem 34. */
  readonly current: number | null;
  fixturesOf(matchday: number): readonly F[];
  /** Früheste Sperre des Spieltags, null ohne Spiele. */
  firstLock(matchday: number): Date | null;
  /** Begonnen ab der ersten Sperre; ein Spieltag ohne Spiele gilt als begonnen. */
  started(matchday: number, now: Date): boolean;
  /** Pause: zwischen Finalisierung des Vorgängers und erster Sperre ≥ 10 Tage; Saisonstart zählt als Pause. */
  isBreak(matchday: number): boolean;
  /** Offen ab der Finalisierung von N−1 bis zur ersten Sperre des aktuellen Spieltags N. */
  transferWindow(now: Date): TransferWindow;
  /**
   * Ab wann der Spieler gesperrt ist (2.5); null ohne Spiel. Mit `matchday` zählt nur dieser
   * Spieltag, sonst jeder offene ab dem aktuellen: Ein vorgezogenes Spiel eines späteren
   * Spieltags sperrt bis zu dessen Finalisierung. Wer an einem Spieltag schon Punkte hat,
   * ist dort gesperrt, auch wenn er inzwischen den Verein gewechselt hat.
   */
  playerLock(
    player: Pick<Player, "id" | "teamId">,
    matchday?: number,
  ): Date | null;
  /** IDs der nach `playerLock` gesperrten Spieler. */
  lockedPlayers(
    players: readonly Pick<Player, "id" | "teamId">[],
    now: Date,
    matchday?: number,
  ): Set<number>;
  /**
   * Erster gewerteter Spieltag eines neuen Managers: der erste ab dem aktuellen, der noch
   * nicht begonnen hat; nie vor dem ersten gewerteten Spieltag der Saison. Hat auch der
   * letzte schon begonnen, bleibt es bei ihm (`started` prüfen).
   */
  firstMatchdayFor(now: Date, firstScoredMatchday: number): number;
  /** Nächste Sperre im aktuellen Spieltag; verlegte Spiele zählen nicht. null, wenn keine mehr kommt. */
  nextLock(now: Date): NextLock<F> | null;
}

/**
 * Sperre eines Spiels: Anpfiff − 90 Min. (2.5). Wird ein Spiel nach hinten verlegt, bleibt
 * die frühere Anstoßzeit maßgeblich: Eine Sperre öffnet sich nicht wieder.
 */
export function lockAt(
  fixture: Pick<Fixture, "kickoffUtc" | "lockKickoffUtc">,
): Date {
  return new Date(
    Date.parse(fixture.lockKickoffUtc ?? fixture.kickoffUtc) -
      RULES.lockLeadMinutes * 60_000,
  );
}

/** Finalisierte Spieltage → Zeitpunkt der Finalisierung: der Stand der finalen Punkte. */
export function finalizedAt(
  points: readonly Pick<
    MatchdayPoints,
    "matchday" | "status" | "generatedAt"
  >[],
): Map<number, Date> {
  return new Map(
    points
      .filter((p) => p.status === "final")
      .map((p) => [p.matchday, new Date(p.generatedAt)]),
  );
}

export function matchdayCalendar<F extends CalendarFixture>(
  fixtures: readonly F[],
  finals: ReadonlyMap<number, Date>,
  /** Punkte je Spieltag, für `playerLock`. */
  points: readonly Pick<MatchdayPoints, "matchday" | "players">[] = [],
): MatchdayCalendar<F> {
  const byMatchday = new Map<number, F[]>();
  for (const f of fixtures) {
    const list = byMatchday.get(f.matchday);
    if (list) list.push(f);
    else byMatchday.set(f.matchday, [f]);
  }
  let current: number | null = null;
  for (let md = 1; md <= RULES.matchdays && current === null; md++)
    if (!finals.has(md)) current = md;

  const fixturesOf = (md: number): readonly F[] => byMatchday.get(md) ?? [];
  const firstLock = (md: number): Date | null => {
    const times = fixturesOf(md).map((f) => lockAt(f).getTime());
    return times.length === 0 ? null : new Date(Math.min(...times));
  };
  const started = (md: number, now: Date): boolean => {
    const lock = firstLock(md);
    return lock === null || now >= lock;
  };
  const isBreak = (md: number): boolean => {
    const lock = firstLock(md);
    if (lock === null) return false;
    const opensAt = finals.get(md - 1);
    return (
      opensAt === undefined ||
      lock.getTime() - opensAt.getTime() >= RULES.breakMinDays * DAY_MS
    );
  };

  const playerLock = (
    player: Pick<Player, "id" | "teamId">,
    matchday?: number,
  ): Date | null => {
    const counts = (md: number) =>
      matchday === undefined
        ? current !== null && md >= current && !finals.has(md)
        : md === matchday;
    const times = [
      ...fixtures
        .filter(
          (f) =>
            counts(f.matchday) &&
            (f.homeTeamId === player.teamId || f.awayTeamId === player.teamId),
        )
        .map((f) => lockAt(f).getTime()),
      ...points
        .filter(
          (p) =>
            counts(p.matchday) && p.players[String(player.id)] !== undefined,
        )
        .map((p) => firstLock(p.matchday)?.getTime() ?? 0),
    ];
    return times.length === 0 ? null : new Date(Math.min(...times));
  };

  return {
    current,
    fixturesOf,
    firstLock,
    started,
    isBreak,
    transferWindow(now) {
      if (current === null) return { open: false };
      const closesAt = firstLock(current);
      if (closesAt === null || now >= closesAt) return { open: false };
      return {
        open: true,
        matchday: current,
        closesAt,
        isBreak: isBreak(current),
      };
    },
    playerLock,
    lockedPlayers(players, now, matchday) {
      return new Set(
        players
          .filter((p) => {
            const lock = playerLock(p, matchday);
            return lock !== null && now >= lock;
          })
          .map((p) => p.id),
      );
    },
    firstMatchdayFor(now, firstScoredMatchday) {
      // Nicht nur einen weiter: Verspätet sich die Finalisierung, können mehrere laufen.
      const begun = (md: number) => firstLock(md) !== null && started(md, now);
      let md = Math.max(firstScoredMatchday, current ?? RULES.matchdays);
      while (md < RULES.matchdays && begun(md)) md++;
      return md;
    },
    nextLock(now) {
      if (current === null) return null;
      const games = fixturesOf(current).filter((f) => f.status !== "postponed");
      const upcoming = games
        .map((fixture) => ({ fixture, at: lockAt(fixture) }))
        .filter((g) => g.at > now)
        .sort((a, b) => a.at.getTime() - b.at.getTime());
      const first = upcoming[0];
      if (!first) return null;
      return { ...first, running: games.some((f) => lockAt(f) <= now) };
    },
  };
}
