// Spielerpunkte (KONZEPT 3) und Spieltagswertung eines Managers (2.3, 2.4, 2.6, 2.8).
import { RULES, type Formation, type Position } from "./config/rules";
import { SCORING } from "./config/scoring";
import { formationOf } from "./lineup";
import { roundHalfAwayFromZero } from "./rounding";
import type { PlayerPoints, PointParts } from "./schemas/data";
import type { Lineup, Transfer } from "./schemas/manager";

/** Leistung eines Spielers in einem gewerteten Spiel, bereits aus den Rohdaten gelesen. */
export interface PlayerMatchInput {
  position: Position;
  minutes: number;
  /** Stand im echten Spiel in der Startelf. */
  started: boolean;
  rating: number | null;
  goals: number;
  assists: number;
  ownGoals: number;
  yellow: boolean;
  yellowRed: boolean;
  red: boolean;
  penMissed: number;
  penSaved: number;
  /** Gegentore seines Teams im ganzen Spiel. */
  teamConceded: number;
}

export type PlayerMatchResult = Omit<PlayerPoints, "eventId">;

const NO_PARTS: PointParts = {
  rating: 0,
  goals: 0,
  assists: 0,
  cleanSheet: 0,
  conceded: 0,
  penSaved: 0,
  penMissed: 0,
  ownGoals: 0,
  cards: 0,
};

/** Basispunkte eines Spielers in einem Spiel, ohne Startelf-Bonus (3.1–3.4). */
export function playerMatchPoints(p: PlayerMatchInput): PlayerMatchResult {
  const head = { minutes: p.minutes, started: p.started, rating: p.rating };
  if (p.minutes <= 0) return { ...head, parts: { ...NO_PARTS }, base: 0 };

  const pos = p.position;
  const defense = p.minutes >= SCORING.defenseMinMinutes;
  const parts: PointParts = {
    rating: ratingPoints(p.rating, p.minutes),
    goals: p.goals * SCORING.goal[pos],
    assists: p.assists * SCORING.assist[pos],
    cleanSheet: defense && p.teamConceded === 0 ? SCORING.cleanSheet[pos] : 0,
    conceded: defense
      ? Math.max(0, p.teamConceded - 1) * SCORING.concededFromSecond[pos]
      : 0,
    penSaved: p.penSaved * SCORING.penSaved[pos],
    penMissed: p.penMissed * SCORING.penMissed,
    ownGoals: p.ownGoals * SCORING.ownGoal,
    cards: cardPoints(p),
  };
  // 0 × negativer Punktwert ergibt −0; + 0 macht daraus eine normale 0.
  for (const k of Object.keys(parts) as (keyof PointParts)[]) parts[k] += 0;
  const sum = Object.values(parts).reduce((a, b) => a + b, 0);
  return { ...head, parts, base: roundHalfAwayFromZero(sum) };
}

/**
 * Noten-Punkte (3.1), ungerundet: (Note − 6,5) × 5, unter 60 Minuten anteilig. In
 * Hundertsteln gerechnet, damit 6.4 exakt −0.5 ergibt.
 */
export function ratingPoints(rating: number | null, minutes: number): number {
  if (rating === null) return 0;
  const { baseline, factor, fullMinutes } = SCORING.rating;
  const hundredths = Math.round(rating * 100) - Math.round(baseline * 100);
  return (
    (((hundredths * factor) / 100) * Math.min(minutes, fullMinutes)) /
    fullMinutes
  );
}

/** Gelb-Rot ersetzt die vorherige Gelbe Karte, eine glatt Rote kommt hinzu. */
function cardPoints(p: PlayerMatchInput): number {
  const red = p.red ? SCORING.red : 0;
  if (p.yellowRed) return SCORING.yellowRed + red;
  return (p.yellow ? SCORING.yellow : 0) + red;
}

export interface SlotScore {
  /** Starter laut Aufstellung des Managers. */
  starterId: number;
  /** Wer tatsächlich gewertet wurde; null, wenn (noch) niemand nachrücken konnte. */
  playerId: number | null;
  subbedIn: boolean;
  /** Noch nicht entschieden: Der Starter oder ein möglicher Nachrücker spielt noch. */
  pending: boolean;
  /** Gesetzt, wenn dieser Nachrücker die Formation geändert hat. */
  formationChange?: { from: Formation; to: Formation };
  base: number;
  startBonus: number;
  points: number;
}

export interface ManagerScore {
  matchday: number;
  slots: SlotScore[];
  /** Formation nach allen Wechseln. */
  formation: Formation;
  captainBonus: number;
  transferPenalty: number;
  total: number;
}

type ScoredPoints = Pick<PlayerPoints, "minutes" | "started" | "base">;

interface Substitution {
  playerId: number;
  formationChange?: { from: Formation; to: Formation };
}

interface SubInput {
  lineup: Lineup;
  positions: ReadonlyMap<number, Position>;
  played: (id: number) => boolean;
  isOpen: (id: number) => boolean;
}

interface SubResult {
  subs: Map<number, Substitution>;
  pending: Set<number>;
  formation: Formation;
}

/** Bankspieler (B1→B3), die noch frei sind und gespielt haben oder noch spielen können. */
function freeBench(
  { lineup, played, isOpen }: SubInput,
  used: ReadonlySet<number>,
): number[] {
  return lineup.bench.b.filter(
    (id) => !used.has(id) && (isOpen(id) || played(id)),
  );
}

/** Erster möglicher Nachrücker derselben Position; den Torwart ersetzt nur der Ersatz-TW. */
function samePositionSub(
  input: SubInput,
  position: Position | undefined,
  used: ReadonlySet<number>,
): number | undefined {
  const { lineup, positions, played, isOpen } = input;
  if (position === "GK")
    return [lineup.bench.gk].find((id) => isOpen(id) || played(id));
  return freeBench(input, used).find((id) => positions.get(id) === position);
}

/**
 * Schritt 1: gleiche Position. Ein offener Starter oder Bankspieler lässt alle
 * späteren Plätze seiner Position warten, denn er könnte ihnen den Nachrücker ändern.
 * `empty` sind die Feldplätze, für die es keinen Nachrücker derselben Position gibt.
 */
function samePositionSubs(
  input: SubInput,
): SubResult & { used: Set<number>; empty: number[] } {
  const { lineup, positions, played, isOpen } = input;
  const subs = new Map<number, Substitution>();
  const pending = new Set<number>();
  const used = new Set<number>();
  const empty: number[] = [];
  const waiting = new Set<Position | undefined>();
  for (const starterId of lineup.starters) {
    const position = positions.get(starterId);
    if (isOpen(starterId)) {
      pending.add(starterId);
      waiting.add(position);
      continue;
    }
    if (played(starterId)) continue;
    const next = samePositionSub(input, position, used);
    if (next === undefined) {
      if (position !== "GK") empty.push(starterId);
    } else if (waiting.has(position) || isOpen(next)) {
      pending.add(starterId);
      waiting.add(position);
    } else {
      used.add(next);
      subs.set(starterId, { playerId: next });
    }
  }
  return { subs, pending, formation: lineup.formation, used, empty };
}

/** Nächster Wechsel mit anderer Position, der eine erlaubte Formation ergibt. */
function crossPositionSub(
  input: SubInput,
  { subs, used, empty }: ReturnType<typeof samePositionSubs>,
): { out: number; sub: number; to: Formation } | null {
  const { lineup, positions } = input;
  const withSub = (out: number, sub: number) =>
    formationOf(
      lineup.starters.map((id) =>
        positions.get(id === out ? sub : (subs.get(id)?.playerId ?? id))!,
      ),
    );
  for (const sub of freeBench(input, used))
    for (const out of empty.filter((id) => !subs.has(id))) {
      const to = withSub(out, sub);
      if (to !== null) return { out, sub, to };
    }
  return null;
}

/**
 * Wer rückt für wen nach (2.3)? Zuerst gleiche Position in der Reihenfolge B1→B3,
 * danach jede Position, solange die Formation erlaubt bleibt. Entschieden wird erst,
 * wenn kein noch offenes Spiel das Ergebnis ändern kann; so wird kein Wechsel wieder
 * zurückgenommen.
 */
function substitutions(matchday: number, input: SubInput): SubResult {
  const state = samePositionSubs(input);
  if (matchday < RULES.crossPositionSubsFrom) return state;

  // Schritt 2: andere Position, erst wenn alle Feldspieler entschieden sind.
  const { lineup, positions, isOpen } = input;
  const undecided = [...lineup.starters, ...lineup.bench.b].some(
    (id) => isOpen(id) && positions.get(id) !== "GK",
  );
  if (undecided) {
    if (freeBench(input, state.used).length > 0)
      for (const id of state.empty) state.pending.add(id);
    return state;
  }
  // Nach jedem Wechsel wieder ab B1: In der neuen Formation passt vielleicht, wer vorher nicht passte.
  let next = crossPositionSub(input, state);
  while (next !== null) {
    state.used.add(next.sub);
    state.subs.set(next.out, {
      playerId: next.sub,
      formationChange: { from: state.formation, to: next.to },
    });
    state.formation = next.to;
    next = crossPositionSub(input, state);
  }
  return state;
}

/**
 * Spieltagspunkte eines Managers: Σ der 11 Slots nach Auto-Wechsel
 * + Kapitänsbonus − Transferabzug (2.8).
 * `points` enthält nur Spieler mit gewertetem Spiel; fehlt ein Spieler, zählt er als
 * 0 Minuten, außer er steht in `open` (sein Spiel hat noch keine Daten).
 */
export function scoreManager(
  matchday: number,
  lineup: Lineup,
  points: Readonly<Record<string, ScoredPoints>>,
  transfers: readonly Pick<Transfer, "matchday" | "free">[],
  positions: ReadonlyMap<number, Position>,
  open: readonly number[] = [],
): ManagerScore {
  const played = (id: number) => (points[id]?.minutes ?? 0) > 0;
  const openIds = new Set(open);
  const { subs, pending, formation } = substitutions(matchday, {
    lineup,
    positions,
    played,
    isOpen: (id) => openIds.has(id),
  });

  const slots = lineup.starters.map((starterId): SlotScore => {
    const sub = subs.get(starterId);
    const playerId = sub?.playerId ?? (played(starterId) ? starterId : null);
    const own = playerId === null ? undefined : points[playerId];
    const base = own?.base ?? 0;
    const startBonus = !sub && own?.started ? SCORING.startBonus : 0;
    return {
      starterId,
      playerId,
      subbedIn: sub !== undefined,
      pending: pending.has(starterId),
      ...(sub?.formationChange && { formationChange: sub.formationChange }),
      base,
      startBonus,
      points: base + startBonus,
    };
  });

  const captainSlot = slots.find(
    (s) => s.starterId === lineup.captain && s.playerId === lineup.captain,
  );
  const captainBonus = captainSlot
    ? captainSlot.points * (SCORING.captainMultiplier - 1)
    : 0;
  const paid = transfers.filter((t) => t.matchday === matchday && !t.free);
  const transferPenalty = paid.length * RULES.extraTransferPenalty;
  const total =
    slots.reduce((sum, s) => sum + s.points, 0) +
    captainBonus -
    transferPenalty;
  return { matchday, slots, formation, captainBonus, transferPenalty, total };
}
