import { describe, expect, it } from "vitest";
import { defaultLineup, type ManagerDoc, type MatchdayPoints } from "@fm/core";

const { leagueTable, matchdayView } = await import("@/lib/standings");
const { players, SQUAD } = await import("@/test/fixtures");

// Standardaufstellung des Test-Kaders: Starter 1 (Verein 1), 11–14, 21–24, 31 (Verein 2), 32 (Verein 3).
const lineup = defaultLineup(
  SQUAD.map((id) => players.find((p) => p.id === id)!),
);
const manager = (userId: string, displayName: string): ManagerDoc => ({
  userId,
  email: `${displayName}@example.org`,
  displayName,
  teamName: `${displayName} FC`,
  passwordHash: "x",
  role: "player",
  createdAt: "2026-10-01T10:00:00Z",
  updatedAt: "2026-10-01T10:00:00Z",
  firstMatchday: 9,
  squad: SQUAD,
  cash: 1,
  lineup,
  lineupHistory: {},
  transfers: [],
  transferBank: { matchday: 9, available: 2 },
});
const tom = manager("11111111-1111-4111-8111-111111111111", "Tom");
const ida = manager("22222222-2222-4222-8222-222222222222", "Ida");

const points = (status: MatchdayPoints["status"]): MatchdayPoints => ({
  matchday: 9,
  status,
  generatedAt: "2026-11-06T22:00:00Z",
  players: {
    "1": {
      eventId: 1,
      minutes: 90,
      started: true,
      rating: 7,
      parts: {
        rating: 5,
        goals: 0,
        assists: 0,
        cleanSheet: 0,
        conceded: 0,
        penSaved: 0,
        penMissed: 0,
        ownGoals: 0,
        cards: 0,
      },
      base: 5,
    },
  },
});
// Verein 1–2 spielt Freitag (gesperrt ab 18:00 UTC), Verein 3–4 Samstag.
const fixtures = [
  { home: 1, away: 2, kickoffUtc: "2026-11-06T19:30:00Z" },
  { home: 3, away: 4, kickoffUtc: "2026-11-07T14:30:00Z" },
].map((f, i) => ({
  matchday: 9,
  openligaMatchId: i,
  homeTeamId: f.home,
  awayTeamId: f.away,
  kickoffUtc: f.kickoffUtc,
  originalKickoffUtc: f.kickoffUtc,
  status: "scheduled" as const,
  dataState: "none" as const,
}));
const game = (status: MatchdayPoints["status"]) => ({
  players,
  teams: [],
  points: [points(status)],
  fixtures,
  season: { firstScoredMatchday: 8 },
});
const FRIDAY_EVENING = new Date("2026-11-06T20:00:00Z");

describe("matchdayView: Sichtbarkeit fremder Aufstellungen (KONZEPT 2.8)", () => {
  it("zeigt die eigene Aufstellung ganz, fremde nur mit gesperrten Spielern", () => {
    const view = matchdayView(
      9,
      [ida, tom],
      tom.userId,
      FRIDAY_EVENING,
      game("running"),
    );
    const [own, other] = view.managers;
    expect(own).toMatchObject({ displayName: "Tom", own: true, hidden: 0 });
    expect(own!.slots).toHaveLength(11);
    // Gesperrt sind am Freitagabend nur Spieler von Verein 1 und 2: TW 1, MF 21, ST 31.
    expect(other!.slots.map((s) => s.starter.id).sort()).toEqual([1, 21, 31]);
    expect(other).toMatchObject({ own: false, hidden: 8, total: 7 });
    expect(other!.slots.find((s) => s.starter.id === 31)!.captain).toBe(true);
  });

  it("zeigt nach der Finalisierung alle Spieler", () => {
    const view = matchdayView(
      9,
      [ida, tom],
      tom.userId,
      FRIDAY_EVENING,
      game("final"),
    );
    expect(
      view.managers.every((m) => m.hidden === 0 && m.slots.length === 11),
    ).toBe(true);
  });

  it("meldet Spieltage ohne Punkte als bevorstehend", () => {
    expect(
      matchdayView(10, [tom], tom.userId, FRIDAY_EVENING, game("running")),
    ).toEqual({
      matchday: 10,
      status: "upcoming",
      shadow: false,
      managers: [],
    });
  });
});

describe("matchdayView: Schattenbetrieb und Prämie (2.7)", () => {
  it("zeigt den Spieltag vor dem ersten gewerteten zur Probe, mit Prämie", () => {
    const g = { ...game("final"), season: { firstScoredMatchday: 10 } };
    const later = (m: ManagerDoc) => ({
      ...m,
      firstMatchday: 10,
      lineupHistory: { "9": lineup },
    });
    const view = matchdayView(
      9,
      [later(tom), later(ida)],
      tom.userId,
      FRIDAY_EVENING,
      g,
    );
    expect(view.shadow).toBe(true);
    expect(view.managers.map((m) => m.displayName)).toEqual(["Tom", "Ida"]);
    expect(view.managers[0]!.bonus).toMatchObject({ bonus: 0, shadow: true });
  });

  it("verrät über einen alten Schattenspieltag keine aktuelle Aufstellung", () => {
    // Ida hat ihren Kader erst nach der Finalisierung gebaut: nichts eingefroren.
    const g = { ...game("final"), season: { firstScoredMatchday: 10 } };
    const late = { ...ida, firstMatchday: 10 };
    expect(
      matchdayView(9, [late], tom.userId, FRIDAY_EVENING, g).managers,
    ).toEqual([]);
  });

  it("gewertete Spieltage sind kein Schattenbetrieb", () => {
    const view = matchdayView(
      9,
      [tom],
      tom.userId,
      FRIDAY_EVENING,
      game("final"),
    );
    expect(view.shadow).toBe(false);
    expect(view.managers[0]!.bonus).toMatchObject({ shadow: false });
  });
});

describe("leagueTable", () => {
  it("zählt Spieltage vor dem Saisonstart nicht, auch wenn der Manager früher begann", () => {
    const g = { ...game("final"), season: { firstScoredMatchday: 10 } };
    const t = leagueTable([tom, ida], FRIDAY_EVENING, g);
    expect(t.matchdays).toEqual([]);
    expect(t.rows.map((r) => r.total)).toEqual([0, 0]);
    expect(t.winners).toEqual({});
  });

  it("rechnet die Tabelle mit Namen und Spieltagssiegern", () => {
    const t = leagueTable([tom, ida], FRIDAY_EVENING, game("final"));
    expect(t.rows.map((r) => [r.rank, r.displayName, r.total])).toEqual([
      [1, "Tom", 7],
      [1, "Ida", 7],
    ]);
    expect(t.winners[9]).toEqual({
      matchday: 9,
      ids: [tom.userId, ida.userId],
      names: ["Tom", "Ida"],
      points: 7,
    });
  });
});

describe("verdeckte Plätze sind aus keiner Summe zu errechnen (2.8)", () => {
  // Starter 1, 21 und 31 haben am Freitag gespielt. 32 (Verein 3, erst Samstag) hat noch 0
  // Minuten, für ihn steht Bankspieler 33 mit 20 Punkten ein: Das darf noch niemand sehen.
  const withSub = (status: MatchdayPoints["status"]) => {
    const g = game(status);
    const md = points(status);
    const played = { ...md.players["1"]!, base: 0 };
    return {
      ...g,
      points: [
        {
          ...md,
          players: {
            ...md.players,
            "21": played,
            "31": played,
            "33": { ...played, started: false, base: 20 },
          },
        },
      ],
    };
  };
  const all = [tom, ida];

  it("Spieltagsansicht: fremde Summe und Median nur aus gesperrten Spielern", () => {
    const view = matchdayView(
      9,
      all,
      tom.userId,
      FRIDAY_EVENING,
      withSub("running"),
    );
    const [own, other] = view.managers;
    expect(own!.total).toBe(33);
    expect(other!.total).toBe(13);
    expect(other!.bonus).toMatchObject({ total: 13, median: 23 });
  });

  it("Tabelle: laufender Spieltag ohne verdeckte Plätze, final mit allen", () => {
    const totals = (status: MatchdayPoints["status"]) =>
      leagueTable(all, FRIDAY_EVENING, withSub(status)).rows.map(
        (r) => r.byMatchday[9],
      );
    expect(totals("running")).toEqual([13, 13]);
    expect(totals("final")).toEqual([33, 33]);
  });
});

describe("leagueTable: Bewegung ▲/▼", () => {
  const md = (matchday: number, id: string, base: number): MatchdayPoints => {
    const p = points("final");
    return { ...p, matchday, players: { [id]: { ...p.players["1"]!, base } } };
  };
  it("vergleicht mit der Tabelle ohne den letzten gewerteten Spieltag", () => {
    // Tom: Kapitän 31 (ST); Ida: Kapitän 1 (TW). Spieltag 9 gewinnt Tom, 10 Ida deutlich.
    const idaCap = { ...ida, lineup: { ...lineup, captain: 1 } };
    const g = { ...game("final"), points: [md(9, "31", 10), md(10, "1", 30)] };
    const t = leagueTable([tom, idaCap], FRIDAY_EVENING, g);
    const by = new Map(t.rows.map((r) => [r.displayName, r]));
    expect(by.get("Ida")).toMatchObject({ rank: 1, movement: 1 });
    expect(by.get("Tom")).toMatchObject({ rank: 2, movement: -1 });
  });

  it("ohne Vorspieltag keine Bewegung", () => {
    const t = leagueTable([tom, ida], FRIDAY_EVENING, game("final"));
    expect(t.rows.every((r) => r.movement === null)).toBe(true);
  });
});

describe("matchdayView: automatische Wechsel (KONZEPT 2.3)", () => {
  // Spieltag 15, ab dem Nachrücker die Formation ändern dürfen.
  const view = (
    minutes: Record<number, number>,
    open: number[],
    viewer = tom.userId,
  ) => {
    const template = points("running").players["1"]!;
    return matchdayView(15, [tom], viewer, new Date("2027-01-10T20:00:00Z"), {
      ...game("running"),
      points: [
        {
          ...points("running"),
          matchday: 15,
          open,
          players: Object.fromEntries(
            Object.entries(minutes).map(([id, m]) => [
              id,
              { ...template, minutes: m, base: m > 0 ? 5 : 0 },
            ]),
          ),
        },
      ],
      fixtures: fixtures.map((f) => ({ ...f, matchday: 15 })),
    }).managers[0]!;
  };
  const gkStarter = lineup.starters[0]!;
  const gkBench = lineup.bench.gk;

  it("wartet auf den Starter: keine Punkte des Bankspielers", () => {
    const v = view({ [gkBench]: 90 }, [gkStarter]);
    expect(v.slots[0]).toMatchObject({
      player: null,
      subbedIn: false,
      waitingFor: "starter",
      points: 0,
    });
    expect(v.total).toBe(0);
  });

  it("wartet auf die Bank, dann steht der Wechsel", () => {
    expect(view({ [gkStarter]: 0 }, [gkBench]).slots[0]!.waitingFor).toBe(
      "bench",
    );
    expect(view({ [gkStarter]: 0, [gkBench]: 90 }, []).slots[0]).toMatchObject({
      subbedIn: true,
      waitingFor: null,
      points: 5,
    });
  });

  it("nennt die neue Formation nur dem eigenen Manager", () => {
    // Alle Starter spielen außer dem ersten ABW; auf der Bank spielt nur der MF.
    const def = lineup.starters[1]!;
    const mid = lineup.bench.b.find(
      (id) => players.find((p) => p.id === id)!.position === "MID",
    )!;
    const minutes = Object.fromEntries(
      [...lineup.starters, mid].map((id) => [id, id === def ? 0 : 90]),
    );
    expect(view(minutes, []).formationChange).toEqual({
      from: "4-4-2",
      to: "3-5-2",
    });
    expect(view(minutes, [], ida.userId).formationChange).toBeNull();
  });
});
