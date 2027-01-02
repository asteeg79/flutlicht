// Automatisches Nachrücken (KONZEPT 2.3): warten, gleiche Position, dann Formationswechsel.
import { describe, expect, it } from "vitest";
import { RULES, type Lineup } from "../src";
import { scoreManager } from "../src/points";
import { lineup442, positions, pts } from "./helpers";

const MD = RULES.crossPositionSubsFrom;
/** Alle Starter haben gespielt, außer den genannten; dazu die Bankspieler mit Punkten. */
function played(
  lineup: Lineup,
  out: readonly number[],
  bench: Record<number, number> = {},
) {
  return Object.fromEntries([
    ...lineup.starters
      .filter((id) => !out.includes(id))
      .map((id) => [id, pts(1)] as const),
    ...out.map((id) => [id, pts(0, 0, false)] as const),
    ...Object.entries(bench).map(([id, base]) => [id, pts(base)] as const),
  ]);
}
const score = (
  lineup: Lineup,
  points: Record<string, ReturnType<typeof pts>>,
  open: number[] = [],
  matchday = MD,
) => scoreManager(matchday, lineup, points, [], positions, open);
const slot = (s: ReturnType<typeof scoreManager>, id: number) =>
  s.slots.find((x) => x.starterId === id)!;

describe("Warten, bis der Ausfall feststeht", () => {
  it("Bank spielt Freitag, Starter Sonntag: noch kein Wechsel", () => {
    const s = score(lineup442, { 7: pts(6) }, [3, 4, 5, 6]);
    expect(s.slots.filter((x) => x.subbedIn)).toEqual([]);
    expect(slot(s, 3)).toMatchObject({
      playerId: null,
      pending: true,
      points: 0,
    });
    expect(s.total).toBe(0);
  });

  it("steht der Ausfall fest, rückt der Bankspieler nach", () => {
    const s = score(lineup442, played(lineup442, [3], { 7: 6 }));
    expect(slot(s, 3)).toMatchObject({
      playerId: 7,
      subbedIn: true,
      pending: false,
      points: 6,
    });
  });

  it("wartet auf einen davorstehenden Starter derselben Position", () => {
    const points = played(lineup442, [4], { 7: 6 });
    delete points[3];
    const s = score(lineup442, points, [3]);
    expect(slot(s, 4)).toMatchObject({ playerId: null, pending: true });
  });

  it("wartet auf einen davorstehenden Bankspieler derselben Position", () => {
    const lineup: Lineup = {
      formation: "3-5-2",
      starters: [1, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14],
      bench: { gk: 2, b: [6, 15, 7] },
      captain: 13,
    };
    const points = played(lineup, [3], { 7: 8 });
    expect(slot(score(lineup, points, [6]), 3)).toMatchObject({
      playerId: null,
      pending: true,
    });
    expect(slot(score(lineup, points), 3)).toMatchObject({ playerId: 7 });
  });

  it("Torwart: wartet auf den Ersatztorwart, sonst auf niemanden", () => {
    const points = played(lineup442, [1]);
    expect(slot(score(lineup442, points, [2]), 1).pending).toBe(true);
    expect(slot(score(lineup442, points, [7]), 1).pending).toBe(false);
  });
});

describe("Nachrücken mit Formationswechsel", () => {
  it("zwei ABW fallen aus: B1 ersetzt den ersten, der MF den zweiten (3-5-2)", () => {
    const s = score(lineup442, played(lineup442, [3, 4], { 7: 6, 12: 5 }));
    expect(slot(s, 3)).toMatchObject({ playerId: 7 });
    expect(slot(s, 3).formationChange).toBeUndefined();
    expect(slot(s, 4)).toMatchObject({
      playerId: 12,
      points: 5,
      startBonus: 0,
      formationChange: { from: "4-4-2", to: "3-5-2" },
    });
    expect(s.formation).toBe("3-5-2");
  });

  it("die Reihenfolge B1→B3 entscheidet, wer kommt", () => {
    const lineup: Lineup = {
      ...lineup442,
      bench: { gk: 2, b: [15, 12, 7] },
    };
    const s = score(lineup, played(lineup, [3], { 15: 2, 12: 9 }));
    expect(slot(s, 3)).toMatchObject({
      playerId: 15,
      formationChange: { from: "4-4-2", to: "3-4-3" },
    });
  });

  it("nicht, wenn die Formation ungültig würde", () => {
    const lineup: Lineup = {
      formation: "3-5-2",
      starters: [1, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14],
      bench: { gk: 2, b: [15, 6, 7] },
      captain: 13,
    };
    const s = score(lineup, played(lineup, [3], { 15: 9 }));
    expect(slot(s, 3)).toMatchObject({ playerId: null, pending: false });
    expect(s.formation).toBe("3-5-2");
  });

  it("nie für den Torwart, nie der Ersatztorwart für einen Feldspieler", () => {
    const s = score(lineup442, played(lineup442, [1, 3], { 2: 4, 12: 5 }));
    expect(slot(s, 1).playerId).toBe(2);
    expect(slot(s, 3).playerId).toBe(12);
    const noGk = score(lineup442, played(lineup442, [1], { 12: 5 }));
    expect(slot(noGk, 1)).toMatchObject({ playerId: null, pending: false });
  });

  it("erst, wenn alle Spieler entschieden sind", () => {
    const points = played(lineup442, [3], { 12: 5 });
    delete points[14];
    const waiting = score(lineup442, points, [14]);
    expect(slot(waiting, 3)).toMatchObject({ playerId: null, pending: true });
    // Kann ohnehin niemand mehr nachrücken, steht die 0 schon fest.
    const none = score(lineup442, { ...points, 12: pts(0, 0) }, [14]);
    expect(slot(none, 3)).toMatchObject({ playerId: null, pending: false });
  });

  it("nicht vor dem Stichtag: dort bleibt der Platz leer wie bisher", () => {
    const points = played(lineup442, [3], { 12: 5 });
    const s = score(lineup442, points, [], MD - 1);
    expect(slot(s, 3)).toMatchObject({ playerId: null, pending: false });
  });

  it("Kapitän fällt aus: der Nachrücker erbt die Verdopplung nicht", () => {
    const lineup = { ...lineup442, captain: 3 };
    const s = score(lineup, played(lineup, [3], { 12: 5 }));
    expect(s.captainBonus).toBe(0);
  });
});
