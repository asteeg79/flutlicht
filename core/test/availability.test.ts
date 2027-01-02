// Markierung „verletzt / gesperrt / fraglich“ (KONZEPT 2.3).
import { describe, expect, it } from "vitest";
import {
  isOut,
  playerAvailability,
  readMissingPlayers,
  SCORING,
  type Fixture,
  type MatchdayPoints,
  type MissingPlayer,
} from "../src";

const fixture = (
  matchday: number,
  kickoffUtc: string,
  dataState: Fixture["dataState"],
): Fixture => ({
  matchday,
  openligaMatchId: matchday,
  sofascoreEventId: matchday,
  homeTeamId: 1,
  awayTeamId: 2,
  kickoffUtc,
  originalKickoffUtc: kickoffUtc,
  status: dataState === "none" ? "scheduled" : "finished",
  dataState,
});
const LAST = 6;
const fixtures = [
  ...[1, 2, 3, 4, 5, LAST].map((n) =>
    fixture(n, `2026-09-0${n}T13:30:00Z`, "final"),
  ),
  fixture(7, "2026-09-12T13:30:00Z", "none"),
];
/** Karten-Punkte von Spieler 10 je Spieltag 1–6. */
const points = (cards: number[]): MatchdayPoints[] =>
  cards.map((c, i) => ({
    matchday: i + 1,
    status: "final",
    generatedAt: "2026-09-01T10:00:00Z",
    players: {
      "10": {
        eventId: i + 1,
        minutes: 90,
        started: true,
        rating: null,
        parts: {
          rating: 0,
          goals: 0,
          assists: 0,
          cleanSheet: 0,
          conceded: 0,
          penSaved: 0,
          penMissed: 0,
          ownGoals: 0,
          cards: c,
        },
        base: c,
      },
    },
  }));
const NONE = [0, 0, 0, 0, 0, 0];
const kind = (cards: number[], missing?: Partial<MissingPlayer>) =>
  playerAvailability(
    [{ id: 10, teamId: 1, active: true }],
    fixtures,
    points(cards),
    new Map([
      [
        LAST,
        missing
          ? [
              {
                playerId: 10,
                type: "missing" as const,
                suspended: false,
                until: null,
                ...missing,
              },
            ]
          : [],
      ],
    ]),
  ).get(10)?.kind;
const { yellow, yellowRed, red } = SCORING;
const AFTER = "2026-09-30T00:00:00+00:00";
const BEFORE = "2026-09-10T00:00:00+00:00";

describe("playerAvailability", () => {
  it("gesperrt: Rot, Gelb-Rot oder fünfte Gelbe im letzten Spiel", () => {
    expect(kind([0, 0, 0, 0, 0, red])).toBe("suspended");
    expect(kind([0, 0, 0, 0, 0, yellowRed])).toBe("suspended");
    expect(kind([0, 0, 0, 0, 0, yellow + red])).toBe("suspended");
    expect(kind([0, yellow, yellow, yellow, yellow, yellow])).toBe("suspended");
  });

  it("nicht gesperrt: vierte Gelbe, Karte aus einem früheren Spiel", () => {
    expect(kind([0, 0, yellow, yellow, yellow, yellow])).toBeUndefined();
    expect(kind([0, 0, 0, 0, red, 0])).toBeUndefined();
    expect(kind([yellow, yellow, yellow, yellow, yellow, 0])).toBeUndefined();
  });

  it("gemeldete Sperre zählt nur, wenn sie das nächste Spiel noch umfasst", () => {
    expect(kind(NONE, { suspended: true, until: AFTER })).toBe("suspended");
    expect(kind(NONE, { suspended: true, until: BEFORE })).toBeUndefined();
  });

  it("verletzt bis nach dem nächsten Spiel, sonst fraglich", () => {
    expect(kind(NONE, { until: AFTER })).toBe("injured");
    expect(kind(NONE, { until: BEFORE })).toBe("doubtful");
    expect(kind(NONE, { until: null })).toBe("doubtful");
    expect(kind(NONE, { type: "doubtful", until: AFTER })).toBe("doubtful");
  });

  it("nennt den Spieltag und markiert nur aktive Spieler mit nächstem Spiel", () => {
    const run = (active: boolean, games: Fixture[]) =>
      playerAvailability(
        [{ id: 10, teamId: 1, active }],
        games,
        points([0, 0, 0, 0, 0, red]),
        new Map(),
      );
    expect(run(true, fixtures).get(10)).toEqual({
      kind: "suspended",
      matchday: LAST,
    });
    expect(run(false, fixtures).size).toBe(0);
    expect(run(true, fixtures.slice(0, LAST)).size).toBe(0);
    expect(run(true, fixtures.slice(LAST)).size).toBe(0);
    // Das nächste Spiel läuft schon: keine Aussage. Ein verlegtes wird übersprungen.
    const next = fixtures[LAST]!;
    const played = fixtures.slice(0, LAST);
    expect(run(true, [...played, { ...next, status: "live" }]).size).toBe(0);
    const later = fixture(8, "2026-09-19T13:30:00Z", "none");
    expect(
      run(true, [...played, { ...next, status: "postponed" }, later]).size,
    ).toBe(1);
  });

  it("isOut: verletzt und gesperrt ja, fraglich nein", () => {
    const at = (k: "injured" | "suspended" | "doubtful") =>
      isOut({ availability: { kind: k, matchday: 1 } });
    expect([at("injured"), at("suspended"), at("doubtful"), isOut({})]).toEqual(
      [true, true, false, false],
    );
  });
});

describe("readMissingPlayers", () => {
  it("liest beide Seiten und übergeht unbekannte Einträge", () => {
    expect(
      readMissingPlayers({
        home: {
          missingPlayers: [
            {
              player: { id: 1, name: "A" },
              type: "missing",
              reason: 13,
              expectedEndDate: AFTER,
            },
            { player: { id: 2 }, type: "neu" },
          ],
        },
        away: { missingPlayers: [{ player: { id: 3 }, type: "doubtful" }] },
      }),
    ).toEqual([
      { playerId: 1, type: "missing", suspended: true, until: AFTER },
      { playerId: 3, type: "doubtful", suspended: false, until: null },
    ]);
  });

  it("ohne Ausfälle oder mit unbekanntem Aufbau leer", () => {
    expect(readMissingPlayers({ home: {}, away: {} })).toEqual([]);
    expect(readMissingPlayers(null)).toEqual([]);
  });
});
