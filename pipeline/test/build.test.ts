import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { build } from "../src/build";

let root: string;
const raw = (p: string) => join(root, "raw", p);
const run = (warn: (m: string) => void = () => {}) =>
  build(join(root, "raw"), join(root, "data"), join(root, "img"), warn);

async function put(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const text = typeof value === "string" ? value : JSON.stringify(value);
  await writeFile(path, path.endsWith(".gz") ? gzipSync(text) : text);
}
const envelope = (data: unknown, fetchedAt = "2026-09-25T10:00:00Z") => ({
  fetchedAt,
  url: "u",
  phase: "p",
  data,
});

// 18 Vereine mit je 23 Spielern (IDs teamIndex*100 + 1..23), damit der Sanity-Guard zufrieden ist.
const TEAMS = Array.from({ length: 18 }, (_, i) => ({
  id: 1000 + i,
  name: `Verein ${i}`,
  shortName: `V${i}`,
  openligaTeamId: i,
  tmClubId: String(i),
}));
const POS = ["G", "D", "D", "D", "D", "M", "M", "M", "M", "F", "F"];
const squad = (t: number) =>
  Array.from({ length: 23 }, (_, k) => ({
    player: {
      id: t * 100 + k + 1,
      name: `Spieler ${t}-${k}`,
      shortName: `S${t}-${k}`,
      position: POS[k % POS.length],
      dateOfBirthTimestamp: 946684800,
      proposedMarketValueRaw: { value: (k + 1) * 1_000_000 },
    },
  }));
const lineup = (t: number) =>
  squad(t)
    .slice(0, 11)
    .map((p) => ({
      player: { id: p.player.id, position: p.player.position },
      teamId: 1000 + t,
      substitute: false,
      statistics: { minutesPlayed: 90, rating: 7.0 },
    }));

/** Ein vollständiger Spielplan: 34 Spieltage mit je 9 Spielen, jeder Verein einmal (Kreisverfahren). */
const SCHEDULE = Array.from({ length: 34 }, (_, md) => {
  const round = md % 17;
  const ring = Array.from({ length: 17 }, (_, k) => 17 - ((k + round) % 17));
  return [0, ...ring].slice(0, 9).map((home, k) => {
    const away = ring[16 - k]!;
    return md < 17 ? [home, away] : [away, home];
  });
}).flatMap((games, md) =>
  games.map(([home, away], k) => ({
    matchID: md * 9 + k + 1,
    matchDateTimeUTC:
      md === 0 ? "2026-09-20T13:30:00Z" : "2027-05-22T13:30:00Z",
    group: { groupOrderID: md + 1 },
    team1: { teamId: home! },
    team2: { teamId: away! },
    matchIsFinished: false,
    matchResults: [] as object[],
  })),
);

/** Spieltag 1 ist gespielt, mit Daten von Sofascore (Events 700–708). */
const MATCHDAY_1 = SCHEDULE.slice(0, 9);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "fm-build-"));
  await put(raw("manual/teams.json"), TEAMS);
  await put(raw("manual/season.json"), { firstScoredMatchday: 1 });
  for (let t = 0; t < 18; t++)
    await put(
      raw(`sofascore/squads/2026-09-25/${1000 + t}.json.gz`),
      envelope({ players: squad(t) }),
    );
  await put(
    raw("openligadb/season-2026.json"),
    envelope(
      SCHEDULE.map((m) =>
        m.group.groupOrderID === 1
          ? {
              ...m,
              matchIsFinished: true,
              matchResults: [
                { resultTypeID: 2, pointsTeam1: 1, pointsTeam2: 0 },
              ],
            }
          : m,
      ),
      "2026-09-26T10:00:00Z",
    ),
  );
  await put(
    raw("sofascore/rounds/round-01.json"),
    envelope({
      events: MATCHDAY_1.map((m, i) => ({
        id: 700 + i,
        startTimestamp: Date.parse(m.matchDateTimeUTC) / 1000,
        homeTeam: { id: 1000 + m.team1.teamId },
        awayTeam: { id: 1000 + m.team2.teamId },
        roundInfo: { round: 1 },
      })),
    }),
  );
  for (const [i, m] of MATCHDAY_1.entries()) {
    await put(
      raw(`sofascore/matches/${700 + i}/final/lineups.json`),
      envelope(
        {
          home: { players: lineup(m.team1.teamId) },
          away: { players: lineup(m.team2.teamId) },
        },
        "2026-09-21T08:15:00Z",
      ),
    );
    await put(
      raw(`sofascore/matches/${700 + i}/final/incidents.json`),
      envelope(
        {
          incidents:
            i === 0
              ? [
                  {
                    incidentType: "goal",
                    incidentClass: "regular",
                    player: { id: 10 },
                  },
                ]
              : [],
        },
        "2026-09-21T08:16:00Z",
      ),
    );
  }
});

const readData = async (file: string) =>
  JSON.parse(await readFile(join(root, "data", file), "utf8"));

describe("pipeline build (raw → data, KONZEPT 6.5)", () => {
  it("schreibt alle Dateien deterministisch", async () => {
    await run();
    const first = await readFile(join(root, "data", "meta.json"), "utf8");

    expect(await readdir(join(root, "data"))).toEqual([
      "fixtures.json",
      "market",
      "meta.json",
      "players.json",
      "points",
      "review",
      "season.json",
      "teams.json",
    ]);
    expect((await readData("players.json")).length).toBe(414);
    expect(
      (await readData("fixtures.json"))
        .slice(8, 10)
        .map((f: { sofascoreEventId?: number; dataState: string }) => [
          f.sofascoreEventId,
          f.dataState,
        ]),
    ).toEqual([
      [708, "final"],
      [undefined, "none"],
    ]);
    const md1 = await readData("points/md-01.json");
    expect(md1).toMatchObject({
      status: "final",
      generatedAt: "2026-09-21T08:16:00Z",
    });
    expect(md1.players["10"].parts.goals).toBe(5);
    // Erster gewerteter Spieltag 1: Spieler 10 (ST, 90′, Note 7, Tor, zu null nicht für ST) → P = 15, E = 4 → +4.4 %
    const history = await readData("market/history.json");
    expect(history["10"]).toHaveLength(1);
    expect(await readData("meta.json")).toMatchObject({
      generatedAt: "2026-09-26T10:00:00.000Z",
      lastFinalMatchday: 1,
    });

    await run();
    expect(await readFile(join(root, "data", "meta.json"), "utf8")).toBe(first);
  });

  it("ein Neustart der Runde lässt die Preise unverändert", async () => {
    await run();
    const files = ["players.json", "market/history.json"];
    const before = await Promise.all(files.map(readData));
    await put(raw("manual/season.json"), {
      firstScoredMatchday: 18,
      pricesFromMatchday: 1,
    });
    await run();
    expect(await readData("season.json")).toMatchObject({
      firstScoredMatchday: 18,
    });
    expect(await Promise.all(files.map(readData))).toEqual(before);
  });

  it("markiert gemeldete Ausfälle in players.json", async () => {
    await put(raw("sofascore/matches/700/final/lineups.json"), {
      ...envelope({
        home: {
          players: lineup(0),
          missingPlayers: [
            {
              player: { id: 15 },
              type: "missing",
              reason: 1,
              description: "Knee Injury",
              expectedEndDate: "2027-12-01T00:00:00+00:00",
            },
          ],
        },
        away: { players: lineup(1) },
      }),
    });
    await run();
    const players = await readData("players.json");
    const marked = players.filter((p: object) => "availability" in p);
    expect(
      marked.map((p: { id: number; availability: unknown }) => [
        p.id,
        p.availability,
      ]),
    ).toEqual([[15, { kind: "injured", matchday: 1 }]]);
  });

  it("löscht Spieltagsdateien, die es nicht mehr gibt", async () => {
    await put(join(root, "data", "points", "md-09.json"), "{}");
    await run();
    expect(await readdir(join(root, "data", "points"))).toEqual(["md-01.json"]);
  });

  it.each([
    ["leeren", 0],
    ["unvollständigen", 305],
  ])(
    "stoppt bei einem %s Spielplan und lässt data/ unberührt",
    async (_name, count) => {
      await run();
      const path = raw("openligadb/season-2026.json");
      const season = JSON.parse(await readFile(path, "utf8"));
      season.data = season.data.slice(0, count);
      await put(path, season);
      await expect(run()).rejects.toThrow(
        `Sanity-Guard: ${count} statt 306 Spiele im Spielplan`,
      );
      expect(await readdir(join(root, "data", "points"))).toEqual([
        "md-01.json",
      ]);
      expect(await readData("fixtures.json")).toHaveLength(306);
    },
  );

  describe("falsche Angaben im Spielplan (KONZEPT 6.4)", () => {
    const PLAN = () => raw("openligadb/season-2026.json");
    /** Ändert den Spielplan nach einem guten Lauf und erwartet den Abbruch. */
    const expectStop = async (
      change: (matches: typeof SCHEDULE) => void,
      message: string,
    ) => {
      await run();
      const before = await readData("fixtures.json");
      const season = JSON.parse(await readFile(PLAN(), "utf8"));
      change(season.data);
      await put(PLAN(), season);
      await expect(run()).rejects.toThrow(message);
      expect(await readData("fixtures.json")).toEqual(before);
    };
    const first = (matches: typeof SCHEDULE) => matches[0]!;

    it("Spiel in einem anderen Spieltag", () =>
      expectStop(
        (m) => (first(m).group.groupOrderID = 2),
        "Spieltag 1: 8 Spiele mit 16 Vereinen",
      ));

    it("getauschte Paarung, obwohl der Spieltag vollständig bleibt", () =>
      expectStop((m) => {
        [m[0]!.team2, m[1]!.team2] = [m[1]!.team2, m[0]!.team2];
      }, "Spiel 700 (Sofascore, Spieltag 1) fehlt im Spielplan"));

    it("Anstoß deutlich vor der Zeit von Sofascore", () =>
      expectStop(
        (m) => (first(m).matchDateTimeUTC = "2026-09-20T12:00:00Z"),
        "Spiel 700: Anstoß 2026-09-20T12:00:00Z, laut Sofascore erst",
      ));

    it("Anstoß nach dem Abruf der Spieldaten", () =>
      expectStop(
        (m) => (first(m).matchDateTimeUTC = "2026-09-25T13:30:00Z"),
        "Spieldaten schon vom 2026-09-21T08:16:00Z",
      ));

    it("beendetes Spiel mit Anstoß in der Zukunft", () =>
      expectStop((m) => {
        m[9]!.matchIsFinished = true;
      }, "Spiel 10: beendet, Anstoß aber erst 2027-05-22T13:30:00Z"));
  });

  it("überspringt Kader-Einträge ohne Geburtsdatum mit Warnung", async () => {
    // Sofascore führt neu gemeldete Nachwuchsspieler zunächst nur mit ID und Namen.
    await put(
      raw("sofascore/squads/2026-10-05/1000.json.gz"),
      envelope({
        players: [
          ...squad(0),
          {
            player: {
              id: 9999,
              name: "Neu Gemeldet",
              shortName: "N. Gemeldet",
            },
          },
        ],
      }),
    );
    const warnings: string[] = [];
    await run((m) => warnings.push(m));

    const players = await readData("players.json");
    expect(players.length).toBe(414);
    expect(players.some((p: { id: number }) => p.id === 9999)).toBe(false);
    expect(warnings).toEqual([
      "Kader 2026-10-05/1000.json.gz: Spieler 9999 (Neu Gemeldet) ohne Geburtsdatum, übersprungen",
    ]);
  });

  describe("unlesbare Kader-Einträge", () => {
    const withBroken = async (broken: unknown[]) => {
      await put(
        raw("sofascore/squads/2026-10-05/1000.json.gz"),
        envelope({ players: [...squad(0), ...broken] }),
      );
      const warnings: string[] = [];
      await run((m) => warnings.push(m));
      return warnings;
    };
    const born = (dateOfBirthTimestamp: unknown) => ({
      player: { id: 9999, name: "X", position: "M", dateOfBirthTimestamp },
    });

    it("einzelne werden mit Warnung übersprungen", async () => {
      const n = squad(0).length;
      expect(await withBroken([born(1e15), born("x"), null])).toEqual(
        [1, 2, 3].map(
          (i) =>
            `Kader 2026-10-05/1000.json.gz: Eintrag ${n + i} unlesbar, übersprungen`,
        ),
      );
      const players = await readData("players.json");
      expect(players.some((p: { id: number }) => p.id === 9999)).toBe(false);
    });

    it("viele heißen, dass sich das Format geändert hat: Abbruch", async () => {
      await expect(withBroken([null, null, null, null])).rejects.toThrow();
    });
  });

  it("schreibt nichts bei kaputtem Raw-File", async () => {
    await put(raw("sofascore/matches/700/final/lineups.json"), "{kaputt");
    await expect(run()).rejects.toThrow();
    expect(existsSync(join(root, "data"))).toBe(false);
  });

  it("schreibt nichts, wenn der Sanity-Guard anschlägt", async () => {
    await put(
      raw("sofascore/matches/700/final/lineups.json"),
      envelope({
        home: { players: lineup(0).slice(0, 5) },
        away: { players: lineup(1) },
      }),
    );
    await expect(run()).rejects.toThrow(
      /Sanity-Guard: Spiel 700: nur 16 Spieler/,
    );
    expect(existsSync(join(root, "data"))).toBe(false);
  });
});

describe("Admin-Änderungen über raw/manual/ (Abnahme M10)", () => {
  it("ein manueller Spielnachtrag ergibt Punkte", async () => {
    // Spiel 700 ohne Sofascore-Daten, dafür vom Admin nachgetragen.
    await rm(raw("sofascore/matches/700"), { recursive: true });
    const row = {
      started: true,
      minutes: 90,
      rating: 7.5,
      goals: 1,
      assists: 0,
      ownGoals: 0,
      yellow: false,
      yellowRed: false,
      red: false,
      penMissed: 0,
      penSaved: 0,
    };
    await put(raw("manual/matches/700.json"), {
      eventId: 700,
      enteredBy: "Alex",
      enteredAt: "2026-09-24T08:00:00Z",
      score: { home: 1, away: 0 },
      players: Array.from({ length: 22 }, (_, k) => ({
        ...row,
        playerId: k < 11 ? k + 1 : 100 + k - 10,
        goals: k === 9 ? 1 : 0,
      })),
    });
    await run();
    const fixtures = await readData("fixtures.json");
    expect(fixtures[0]).toMatchObject({
      sofascoreEventId: 700,
      dataState: "manual",
    });
    const md1 = await readData("points/md-01.json");
    expect(md1.status).toBe("final");
    // Spieler 10 (ST): Note 7.5 → 5, Tor 5 → 10
    expect(md1.players["10"]).toMatchObject({ eventId: 700, base: 10 });
  });

  it("ein Mapping-Fix entfernt den Eintrag aus der Review-Liste", async () => {
    await run();
    const before = (await readData("review/mapping.json")).map(
      (m: { playerId: number }) => m.playerId,
    );
    expect(before).toContain(1);
    await put(raw("manual/mapping.json"), { "1": null });
    await run();
    const after = (await readData("review/mapping.json")).map(
      (m: { playerId: number }) => m.playerId,
    );
    expect(after).not.toContain(1);
    expect(after).toHaveLength(before.length - 1);
  });
});
