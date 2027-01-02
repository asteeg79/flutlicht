// Taktgeber (KONZEPT 9): entscheidet rein und deterministisch, welche Aktionen fällig
// sind. Jede Aktion hat einen Schlüssel und wird höchstens einmal ausgeführt; die App
// führt aus, merkt sich die Schlüssel in system-state und sendet die Pushes.
import { matchdayBonuses, type MatchdayBonus } from "./bonus";
import { RULES, type Position } from "./config/rules";
import { isOut } from "./availability";
import { scraperAlarms } from "./freshness";
import { isScoredMatchday, participation } from "./participation";
import {
  finalizedAt,
  matchdayCalendar,
  type MatchdayCalendar,
} from "./calendar";
import { finalizationKey, unfinalizedMatchdays } from "./finalization";
import { fixtureCounts, HAS_DATA } from "./matchday";
import { round1 } from "./rounding";
import { matchdayRanks, roundScore, scoreLeague, standings } from "./standings";
import { TIMEZONE } from "./time";
import { rollTransferBank } from "./transfers";
import type { Fixture, MatchdayPoints, Player } from "./schemas/data";
import type { ManagerDoc } from "./schemas/manager";
import type { ScraperHeartbeat } from "./schemas/scraper";

const HOUR_MS = 60 * 60 * 1000;
const DAILY_FROM_HOUR = 20;

export type PushKind = "reminder" | "daily" | "final" | "subs";

export type TickAction =
  | { kind: "finalize"; key: string; matchday: number }
  | {
      kind: "push";
      key: string;
      userId: string;
      /** "alarm": Scraper-Alarm, geht ohne Einstellung an die Admins. */
      pref: PushKind | "alarm";
      title: string;
      body: string;
      url: string;
    };

export interface TickInput {
  now: Date;
  /** Schon ausgeführte Schlüssel aus system-state. */
  done: ReadonlySet<string>;
  managers: readonly ManagerDoc[];
  players: readonly Pick<
    Player,
    "id" | "teamId" | "active" | "position" | "shortName" | "availability"
  >[];
  fixtures: readonly Fixture[];
  points: readonly MatchdayPoints[];
  firstScoredMatchday: number;
  /** Letztes Lebenszeichen des Heim-Rechners; null, solange er sich nie gemeldet hat. */
  scraper: ScraperHeartbeat | null;
}

// Formatter einmal je Modul: der Tick läuft alle 10 Minuten über alle Spiele.
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: TIMEZONE });
// formatToParts statt format: „de-DE“ schreibt sonst „20 Uhr“.
const hourFormat = new Intl.DateTimeFormat("de-DE", {
  timeZone: TIMEZONE,
  hour: "numeric",
  hourCycle: "h23",
});
const weekdayFormat = new Intl.DateTimeFormat("de-DE", {
  timeZone: TIMEZONE,
  weekday: "long",
});
const berlinDate = (d: Date) => dateFormat.format(d);
const berlinHour = (d: Date) =>
  Number(hourFormat.formatToParts(d).find((p) => p.type === "hour")!.value);
const berlinWeekday = (d: Date) => weekdayFormat.format(d);

/** Was vor der ersten Sperre an der Aufstellung fehlt; null, wenn alles passt. */
function lineupProblem(
  manager: Pick<ManagerDoc, "lineup">,
  scored: boolean,
  byId: ReadonlyMap<number, TickInput["players"][number]>,
  playing: ReadonlySet<number>,
): string | null {
  if (manager.lineup === null) return "du hast noch keinen Kader";
  if (!scored) return null;
  const starters = manager.lineup.starters.map((id) => byId.get(id));
  if (starters.some((p) => !p?.active || !playing.has(p.teamId)))
    return "deine Aufstellung ist unvollständig";
  const out = starters.filter((p) => p !== undefined && isOut(p));
  if (out.length === 0) return null;
  return out.length === 1
    ? `${out[0]!.shortName} fällt voraussichtlich aus`
    : `${out.length} deiner Starter fallen voraussichtlich aus`;
}

export function planTick(input: TickInput): TickAction[] {
  const actions: TickAction[] = [];
  const wantsPush = (m: ManagerDoc, pref: PushKind) =>
    m.push !== undefined && m.push.prefs[pref];
  const push = (
    m: ManagerDoc,
    pref: PushKind,
    key: string,
    title: string,
    body: string,
    url: string,
  ) => {
    if (!input.done.has(key) && wantsPush(m, pref)) {
      actions.push({
        kind: "push",
        key,
        userId: m.userId,
        pref,
        title,
        body,
        url,
      });
    }
  };
  const byId = new Map(input.players.map((p) => [p.id, p]));
  const positions = new Map(input.players.map((p) => [p.id, p.position]));
  const finals = finalizedAt(input.points);
  const calendar = matchdayCalendar(input.fixtures, finals);
  const current = calendar.current;

  // Finalisierung aller finalen Spieltage, die noch nicht verbucht sind.
  for (const md of unfinalizedMatchdays(finals, input.done))
    actions.push({ kind: "finalize", key: finalizationKey(md), matchday: md });

  // Erinnerungen 24 h / 3 h vor der ersten Sperre des aktuellen Spieltags.
  if (current !== null) {
    const fixtures = calendar.fixturesOf(current);
    const lock = calendar.firstLock(current);
    const until = lock === null ? -1 : lock.getTime() - input.now.getTime();
    const window =
      until > 3 * HOUR_MS && until <= 24 * HOUR_MS
        ? 24
        : until > 0 && until <= 3 * HOUR_MS
          ? 3
          : null;
    if (window !== null) {
      const playing = new Set(
        fixtures
          .filter(fixtureCounts)
          .flatMap((f) => [f.homeTeamId, f.awayTeamId]),
      );
      for (const m of input.managers) {
        const problem = lineupProblem(
          m,
          participation(m, current, input.firstScoredMatchday) === "scored",
          byId,
          playing,
        );
        if (problem === null) continue;
        push(
          m,
          "reminder",
          `remind${window}:${current}:${m.userId}`,
          "Aufstellung prüfen",
          `⏰ Noch ${window} Std. bis zur ersten Sperre an Spieltag ${current} — ${problem}.`,
          m.lineup === null ? "/markt" : "/team",
        );
      }
    }
  }

  // Automatische Wechsel (2.3): ein Push je entschiedenem Wechsel, bis der Spieltag
  // verbucht ist. Erst ab dem Stichtag, damit keine alten Wechsel nachgemeldet werden.
  for (const md of input.points) {
    if (
      md.matchday < RULES.crossPositionSubsFrom ||
      input.done.has(finalizationKey(md.matchday))
    )
      continue;
    const name = (id: number) => byId.get(id)?.shortName ?? `Spieler ${id}`;
    for (const m of input.managers) {
      const round = roundScore(m, md, positions, input.firstScoredMatchday);
      if (round?.kind !== "scored") continue;
      for (const s of round.score.slots) {
        if (!s.subbedIn || s.playerId === null) continue;
        const change = s.formationChange;
        push(
          m,
          "subs",
          `sub:${md.matchday}:${m.userId}:${s.starterId}:${s.playerId}`,
          `Wechsel an Spieltag ${md.matchday}`,
          `🔁 ${name(s.playerId)} rückt für ${name(s.starterId)} nach.${
            change
              ? ` Deine Elf zählt jetzt als ${change.to} statt ${change.from}.`
              : ""
          }`,
          `/spieltag/${md.matchday}`,
        );
      }
    }
  }

  // Tagesfazit: alle heutigen Spiele haben Daten, nach 20:00 Uhr (Berlin).
  const today = berlinDate(input.now);
  const todays = input.fixtures.filter(
    (f) => fixtureCounts(f) && berlinDate(new Date(f.kickoffUtc)) === today,
  );
  if (
    todays.length > 0 &&
    berlinHour(input.now) >= DAILY_FROM_HOUR &&
    todays.every((f) => HAS_DATA.has(f.dataState))
  ) {
    const md = todays[0]!.matchday;
    const points = input.points.find((p) => p.matchday === md);
    if (points) {
      const scores = scoreLeague(
        input.managers,
        [points],
        positions,
        input.firstScoredMatchday,
      );
      const totals = [...scores].flatMap(([userId, byMd]) => {
        const s = byMd.get(md);
        return s ? [{ userId, total: s.total }] : [];
      });
      const ranks = matchdayRanks(totals);
      for (const m of input.managers) {
        const mine = totals.find((t) => t.userId === m.userId);
        const place = ranks.get(m.userId);
        if (!mine || place === undefined) continue;
        const status = points.status === "final" ? "final" : "vorläufig";
        push(
          m,
          "daily",
          `daily:${today}:${m.userId}`,
          `Spieltag ${md}`,
          `📊 ${berlinWeekday(input.now)}: ${mine.total} Punkte (${status}). Du bist ${place}. im Spieltag.`,
          `/spieltag/${md}`,
        );
      }
    }
  }

  // Endergebnis-Push nach der Finalisierung (nur gewertete Spieltage).
  const scored = input.points.filter(
    (p) =>
      p.status === "final" &&
      isScoredMatchday(p.matchday, input.firstScoredMatchday),
  );
  if (scored.length > 0) {
    const scores = scoreLeague(
      input.managers,
      input.points,
      positions,
      input.firstScoredMatchday,
    );
    const statusOf = new Map(input.points.map((p) => [p.matchday, p.status]));
    for (const md of scored) {
      const table = standings(scores, statusOf, md.matchday);
      const winners = (table.winners[md.matchday] ?? [])
        .map(
          (id) =>
            input.managers.find((m) => m.userId === id)?.displayName ?? "?",
        )
        .join(", ");
      const top = Math.max(
        ...[...scores.values()].map(
          (b) => b.get(md.matchday)?.total ?? -Infinity,
        ),
      );
      for (const m of input.managers) {
        const mine = scores.get(m.userId)?.get(md.matchday);
        const row = table.rows.find((r) => r.userId === m.userId);
        if (!mine || !row) continue;
        push(
          m,
          "final",
          `finalpush:${md.matchday}:${m.userId}`,
          `Spieltag ${md.matchday} final`,
          `🏁 Spieltag ${md.matchday} final: ${mine.total} Punkte, Platz ${row.rank} gesamt. Spieltagssieger: ${winners} (${top}).`,
          `/spieltag/${md.matchday}`,
        );
      }
    }
  }

  // Scraper-Alarme (Stille, Pause, aufgegebener Job): ein Push je Vorfall an die Admins.
  for (const alarm of scraperAlarms(input.scraper, input.now)) {
    for (const m of input.managers) {
      const key = `${alarm.key}:${m.userId}`;
      if (m.role !== "admin" || !m.push || input.done.has(key)) continue;
      actions.push({
        kind: "push",
        key,
        userId: m.userId,
        pref: "alarm",
        title: alarm.title,
        body: alarm.body,
        url: "/admin",
      });
    }
  }
  return actions;
}

/**
 * Finalisierung von Spieltag n für einen Manager (KONZEPT 9): Aufstellung einfrieren
 * und die Transferbank bis n fortschreiben. Idempotent: ein schon eingefrorener Stand
 * bleibt, eine schon fortgeschriebene Bank auch.
 */
export function finalizeManager(
  doc: ManagerDoc,
  matchday: number,
  calendar: Pick<MatchdayCalendar, "isBreak">,
  /** Spieltagsprämie (2.7), vorab für alle Manager mit `matchdayBonuses` berechnet. */
  bonus: {
    firstScoredMatchday: number;
    bonus: number;
    /** Stand der finalen Punkte; undefined, wenn es keine gibt. */
    finalizedAt: string | undefined;
  },
): ManagerDoc {
  const key = String(matchday);
  const kind = participation(doc, matchday, bonus.firstScoredMatchday);
  // Eingefroren wird, was gewertet wird, und der Schattenbetrieb (zum Nachsehen). Den
  // Schattenspieltag nur mit einer Aufstellung von davor: Eine spätere sähen sonst alle vor
  // ihrer Sperre (2.8). Gewertete Spieltage schützt schon `finalizationPending`.
  const inTime =
    kind === "scored" ||
    (kind === "shadow" &&
      bonus.finalizedAt !== undefined &&
      Date.parse(doc.updatedAt) <= Date.parse(bonus.finalizedAt));
  const lineupHistory =
    doc.lineup && inTime && doc.lineupHistory[key] === undefined
      ? { ...doc.lineupHistory, [key]: doc.lineup }
      : doc.lineupHistory;
  // Gutgeschrieben wird nur an gewerteten Spieltagen und nur einmal.
  const credit = kind === "scored" && doc.matchdayBonuses?.[key] === undefined;
  const money = credit
    ? {
        cash: round1(doc.cash + bonus.bonus),
        matchdayBonuses: { ...doc.matchdayBonuses, [key]: bonus.bonus },
      }
    : {};
  // Nach dem letzten Spieltag öffnet kein Fenster mehr: Die Bank bleibt dort stehen.
  let bank = doc.transferBank;
  while (bank.matchday <= matchday && bank.matchday < RULES.matchdays) {
    const unlimited =
      bank.matchday <= doc.firstMatchday || calendar.isBreak(bank.matchday);
    bank = rollTransferBank(bank, unlimited);
  }
  return { ...doc, ...money, lineupHistory, transferBank: bank };
}

/**
 * Finalisierung von Spieltag `matchday` für alle Manager. Die Prämie hängt am Median
 * aller (2.7), deshalb wird sie aus `managers` vorab berechnet; die zurückgegebene
 * Funktion finalisiert danach jedes Dokument, auch ein inzwischen frisch geladenes.
 */
export function matchdayFinalizer(
  managers: readonly ManagerDoc[],
  matchday: number,
  points: readonly MatchdayPoints[],
  positions: ReadonlyMap<number, Position>,
  calendar: Pick<MatchdayCalendar, "isBreak">,
  firstScoredMatchday: number,
): (doc: ManagerDoc) => ManagerDoc {
  const md = points.find((p) => p.matchday === matchday);
  const bonuses = md
    ? matchdayBonuses(managers, md, positions, firstScoredMatchday)
    : new Map<string, MatchdayBonus>();
  return (doc) =>
    finalizeManager(doc, matchday, calendar, {
      firstScoredMatchday,
      bonus: bonuses.get(doc.userId)?.bonus ?? 0,
      finalizedAt: md?.generatedAt,
    });
}
