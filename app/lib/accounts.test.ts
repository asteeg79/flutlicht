import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Lokaler Storage in einem frischen Verzeichnis je Test (Workgrid-Muster: kein Redis im Test).
beforeEach(async () => {
  vi.stubEnv(
    "FM_LOCAL_DATA_DIR",
    await mkdtemp(join(tmpdir(), "fm-accounts-")),
  );
  vi.stubEnv("APP_ENCRYPTION_SECRET", "test-secret-00000000000000000000");
  vi.stubEnv("ADMIN_EMAILS", "Alex@Example.org, other@example.org");
});

// NextAuth selbst wird hier nicht gebraucht, nur authorizeCredentials.
vi.mock("next-auth", () => ({
  default: () => ({}),
  CredentialsSignin: class extends Error {},
}));

// Zählt die Passwortprüfungen, rechnet aber echt.
const verified: string[] = [];
vi.mock("@/lib/password", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/password")>();
  return {
    ...real,
    verifyPassword: (password: string, stored: string) => {
      verified.push(stored);
      return real.verifyPassword(password, stored);
    },
  };
});

const { registerManager, resetPassword, updateProfile } =
  await import("@/lib/accounts");
const { authorizeCredentials } = await import("@/lib/auth");
const storage = await import("@/lib/storage");
const { finals, gameData } = await import("@/lib/game-data");
const { matchdayCalendar } = await import("@fm/core");

const NOW = new Date("2026-09-25T12:00:00Z");
const input = (over: Record<string, unknown> = {}) => ({
  email: "Tom@Example.org ",
  password: "zehn-zeichen",
  displayName: "Tom",
  teamName: "Flutlicht FC",
  inviteCode: "abcd 2345",
  ...over,
});

async function seedInvites(...codes: string[]) {
  await storage.saveLeague({
    invites: (codes.length ? codes : ["ABCD2345"]).map((code) => ({
      code,
      createdAt: NOW.toISOString(),
    })),
    resets: [],
  });
}

describe("registerManager (KONZEPT 8.2)", () => {
  it("legt mit gültigem Code einen Manager an und verbraucht den Code", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    // Echte Daten: Der Einstieg hängt davon ab, welche Spieltage schon final sind (core/league.test.ts).
    const firstMatchday = matchdayCalendar(
      gameData.fixtures,
      finals(),
    ).firstMatchdayFor(NOW, gameData.season.firstScoredMatchday);
    expect(doc).toMatchObject({
      email: "tom@example.org",
      role: "player",
      squad: [],
      lineup: null,
      cash: gameData.season.startBudget,
      firstMatchday,
      transferBank: { matchday: firstMatchday, available: 2 },
    });
    expect(await storage.loadEmailIndex()).toEqual({
      "tom@example.org": doc.userId,
    });
    expect((await storage.loadLeague()).invites[0]).toMatchObject({
      usedBy: doc.userId,
      usedAt: NOW.toISOString(),
    });
    expect(await storage.loadManager(doc.userId)).toEqual(doc);
  });

  it("weist ungültige, fehlende und schon benutzte Codes ab", async () => {
    await seedInvites();
    await expect(
      registerManager(input({ inviteCode: "NOPE2345" }), NOW),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      registerManager(input({ inviteCode: undefined }), NOW),
    ).rejects.toMatchObject({ status: 400 });
    await registerManager(input(), NOW);
    await expect(
      registerManager(input({ email: "neu@example.org" }), NOW),
    ).rejects.toMatchObject({
      status: 400,
      message: "Der Einladungscode ist ungültig oder schon benutzt.",
    });
  });

  it("weist eine schon registrierte E-Mail mit 409 ab", async () => {
    await seedInvites("ABCD2345", "EFGH2345");
    await registerManager(input(), NOW);
    await expect(
      registerManager(input({ inviteCode: "EFGH2345" }), NOW),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("prüft Passwortlänge und E-Mail mit verständlicher Meldung", async () => {
    await seedInvites();
    await expect(
      registerManager(input({ password: "zu-kurz" }), NOW),
    ).rejects.toMatchObject({
      message: "Das Passwort braucht mindestens 10 Zeichen.",
    });
    await expect(
      registerManager(input({ email: "kein-at" }), NOW),
    ).rejects.toMatchObject({
      message: "Bitte gib eine gültige E-Mail-Adresse ein.",
    });
  });

  it("lässt nur das erste Konto als Admin (ADMIN_EMAILS) ohne Einladungscode rein", async () => {
    const doc = await registerManager(
      input({ email: "alex@example.org", inviteCode: undefined }),
      NOW,
    );
    expect(doc.role).toBe("admin");
    // Ab jetzt gibt es Codes: Die zweite Admin-Adresse zu kennen reicht nicht mehr.
    const second = { email: "other@example.org", inviteCode: undefined };
    await expect(registerManager(input(second), NOW)).rejects.toMatchObject({
      status: 400,
      message: "Der Einladungscode ist ungültig oder schon benutzt.",
    });
    await seedInvites();
    const other = await registerManager(
      input({ email: "other@example.org" }),
      NOW,
    );
    expect(other.role).toBe("admin");
  });

  it("verrät ohne gültigen Code nicht, ob es ein Konto schon gibt", async () => {
    await seedInvites("ABCD2345", "EFGH2345");
    await registerManager(input(), NOW);
    const known = registerManager(input({ inviteCode: "FALSCH22" }), NOW);
    await expect(known).rejects.toMatchObject({
      status: 400,
      message: "Der Einladungscode ist ungültig oder schon benutzt.",
    });
    await expect(
      registerManager(input({ inviteCode: "EFGH2345" }), NOW),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("lässt ohne Einladungscode niemanden sonst rein, auch nicht als Erster", async () => {
    await expect(
      registerManager(input({ inviteCode: undefined }), NOW),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("updateProfile: Anzeige- und Teamname ändern", () => {
  it("speichert beide Namen getrimmt, der Rest des Kontos bleibt", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    const updated = await updateProfile(doc.userId, {
      displayName: "  Tommy ",
      teamName: "Kreidelinie FC",
    });
    expect(updated).toMatchObject({
      displayName: "Tommy",
      teamName: "Kreidelinie FC",
    });
    const saved = await storage.loadManager(doc.userId);
    expect(saved).toMatchObject({
      displayName: "Tommy",
      teamName: "Kreidelinie FC",
      email: doc.email,
      passwordHash: doc.passwordHash,
      updatedAt: doc.updatedAt,
    });
  });

  it("weist leere und zu lange Namen mit verständlicher Meldung ab", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    await expect(
      updateProfile(doc.userId, { displayName: "   ", teamName: "X" }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Bitte gib einen Anzeigenamen ein.",
    });
    await expect(
      updateProfile(doc.userId, {
        displayName: "Tom",
        teamName: "x".repeat(41),
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: "Der Teamname darf höchstens 40 Zeichen haben.",
    });
  });

  it("antwortet ohne Konto mit 404", async () => {
    await expect(
      updateProfile("fehlt", { displayName: "A", teamName: "B" }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("Anmeldung und Passwort-Reset (KONZEPT 8.3)", () => {
  it("meldet mit richtigem Passwort an, sonst nicht", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    expect(
      await authorizeCredentials({
        email: "TOM@example.org",
        password: "zehn-zeichen",
      }),
    ).toEqual({
      id: doc.userId,
      email: "tom@example.org",
      name: "Tom",
      role: "player",
      sessionVersion: 0,
    });
    expect(
      await authorizeCredentials({
        email: "tom@example.org",
        password: "falsch-falsch",
      }),
    ).toBeNull();
    expect(
      await authorizeCredentials({
        email: "wer@example.org",
        password: "zehn-zeichen",
      }),
    ).toBeNull();
    expect(await authorizeCredentials(null)).toBeNull();
  });

  it("prüft auch für unbekannte Adressen ein Passwort, sonst verrät die Dauer das Konto", async () => {
    const { DUMMY_HASH, hashPassword } = await import("@/lib/password");
    verified.length = 0;
    expect(
      await authorizeCredentials({
        email: "niemand@example.org",
        password: "zehn-zeichen",
      }),
    ).toBeNull();
    expect(verified).toEqual([DUMMY_HASH]);
    // Gleiche Parameter wie ein echter Hash, also gleicher Aufwand.
    const params = (hash: string) => hash.split("$").slice(0, 4);
    expect(params(DUMMY_HASH)).toEqual(params(await hashPassword("x")));
  });

  it("setzt mit gültigem Reset-Code ein neues Passwort, einmalig", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    const league = await storage.loadLeague();
    await storage.saveLeague({
      ...league,
      resets: [
        { code: "RSET2345", userId: doc.userId, createdAt: NOW.toISOString() },
      ],
    });

    const later = new Date("2026-09-25T13:00:00Z");
    await resetPassword(
      { email: "tom@example.org", code: "rset2345", password: "ganz-neues-pw" },
      later,
    );
    expect(
      await authorizeCredentials({
        email: "tom@example.org",
        password: "ganz-neues-pw",
      }),
    ).not.toBeNull();
    expect(
      await authorizeCredentials({
        email: "tom@example.org",
        password: "zehn-zeichen",
      }),
    ).toBeNull();
    await expect(
      resetPassword(
        {
          email: "tom@example.org",
          code: "RSET2345",
          password: "noch-ein-pw1",
        },
        later,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("entwertet beim Reset alle offenen Codes des Kontos und meldet Push-Geräte ab", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    const createdAt = NOW.toISOString();
    const other = "22222222-2222-4222-8222-222222222222";
    await storage.saveLeague({
      invites: [],
      resets: [
        { code: "RSET2345", userId: doc.userId, createdAt },
        { code: "RSET3456", userId: doc.userId, createdAt },
        { code: "RSET4567", userId: other, createdAt },
      ],
    });
    await storage.saveManager({
      ...doc,
      push: {
        subscriptions: [
          {
            endpoint: "https://fcm.googleapis.com/fcm/send/fremd",
            keys: { p256dh: "p", auth: "a" },
          },
        ],
        prefs: { reminder: true, daily: true, final: true, subs: true },
      },
    });
    const reset = (code: string) =>
      resetPassword({ email: doc.email, code, password: "ganz-neues-pw" }, NOW);
    await reset("RSET3456");
    expect((await storage.loadManager(doc.userId))!.push).toBeUndefined();
    await expect(reset("RSET2345")).rejects.toMatchObject({ status: 400 });
    // Codes anderer Konten bleiben gültig.
    expect(
      (await storage.loadLeague()).resets
        .filter((r) => !r.usedAt)
        .map((r) => r.code),
    ).toEqual(["RSET4567"]);
  });

  it("weist abgelaufene und fremde Reset-Anfragen mit derselben Meldung ab", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    await storage.saveLeague({
      invites: [],
      resets: [
        { code: "RSET2345", userId: doc.userId, createdAt: NOW.toISOString() },
      ],
    });
    const message =
      "E-Mail oder Reset-Code passen nicht. Codes gelten 24 Stunden und nur einmal.";
    const tooLate = new Date("2026-09-26T12:00:00Z");
    await expect(
      resetPassword(
        {
          email: "tom@example.org",
          code: "RSET2345",
          password: "ganz-neues-pw",
        },
        tooLate,
      ),
    ).rejects.toMatchObject({ message });
    await expect(
      resetPassword(
        {
          email: "wer@example.org",
          code: "RSET2345",
          password: "ganz-neues-pw",
        },
        NOW,
      ),
    ).rejects.toMatchObject({ message });
  });
});

describe("Limit je Konto (KONZEPT 8.3)", () => {
  // Eigene Adressen: Der Zähler lebt im Speicher und gilt für alle Tests dieser Datei.
  const email = "limit@example.org";

  it("sperrt die Anmeldung nach 30 Versuchen, auch mit richtigem Passwort", async () => {
    await seedInvites();
    await registerManager(input({ email }), NOW);
    const attempt = (password: string) =>
      authorizeCredentials({ email: "Limit@Example.org", password });
    const wrong = await Promise.all(
      Array.from({ length: 29 }, () => attempt("falsch")),
    );
    expect(wrong.every((r) => r === null)).toBe(true);
    expect(await attempt("zehn-zeichen")).not.toBeNull();
    await expect(attempt("zehn-zeichen")).rejects.toMatchObject({
      code: "too-many",
    });
  });

  it("sperrt den Reset nach 30 Versuchen mit 429, auch für unbekannte Adressen", async () => {
    const attempt = () =>
      resetPassword(
        {
          email: "niemand@example.org",
          code: "RSET2345",
          password: "ganz-neues-pw",
        },
        NOW,
      );
    for (let i = 0; i < 30; i++)
      await expect(attempt()).rejects.toMatchObject({ status: 400 });
    await expect(attempt()).rejects.toMatchObject({ status: 429 });
  });
});

describe("gleichzeitige Anfragen", () => {
  const settle = async (runs: Promise<unknown>[]) =>
    (await Promise.allSettled(runs)).map((r) => r.status).sort();

  it("ein Einladungscode legt nur ein Konto an", async () => {
    await seedInvites();
    expect(
      await settle(
        ["a@example.org", "b@example.org", "c@example.org"].map((email) =>
          registerManager(input({ email }), NOW),
        ),
      ),
    ).toEqual(["fulfilled", "rejected", "rejected"]);
    expect(Object.keys(await storage.loadEmailIndex())).toHaveLength(1);
    expect(await storage.listAllManagers()).toHaveLength(1);
  });

  it("zwei Konten mit eigenen Codes verdrängen sich nicht aus dem Index", async () => {
    await seedInvites("ABCD2345", "EFGH2345");
    await Promise.all([
      registerManager(input({ email: "a@example.org" }), NOW),
      registerManager(
        input({ email: "b@example.org", inviteCode: "EFGH2345" }),
        NOW,
      ),
    ]);
    expect(Object.keys(await storage.loadEmailIndex()).sort()).toEqual([
      "a@example.org",
      "b@example.org",
    ]);
    const { invites } = await storage.loadLeague();
    expect(invites.every((i) => i.usedBy)).toBe(true);
  });

  it("dieselbe Adresse gibt es nur einmal, der zweite Code bleibt gültig", async () => {
    await seedInvites("ABCD2345", "EFGH2345");
    expect(
      await settle([
        registerManager(input(), NOW),
        registerManager(input({ inviteCode: "EFGH2345" }), NOW),
      ]),
    ).toEqual(["fulfilled", "rejected"]);
    expect(await storage.listAllManagers()).toHaveLength(1);
    const { invites } = await storage.loadLeague();
    expect(invites.filter((i) => i.usedBy)).toHaveLength(1);
    expect(invites.find((i) => !i.usedBy)).not.toHaveProperty("usedAt");
  });

  it("ohne Code kommt nur ein Admin-Konto hinein", async () => {
    expect(
      await settle(
        ["alex@example.org", "other@example.org"].map((email) =>
          registerManager(input({ email, inviteCode: undefined }), NOW),
        ),
      ),
    ).toEqual(["fulfilled", "rejected"]);
    expect(await storage.listAllManagers()).toHaveLength(1);
  });

  it("ein Reset-Code gilt nur einmal", async () => {
    await seedInvites();
    const doc = await registerManager(input(), NOW);
    await storage.saveLeague({
      invites: [],
      resets: [
        {
          code: "RESET234",
          userId: doc.userId,
          createdAt: NOW.toISOString(),
        },
      ],
    });
    const reset = (password: string) =>
      resetPassword(
        { email: "tom@example.org", code: "RESET234", password },
        NOW,
      );
    expect(
      await settle([reset("neues-passwort-1"), reset("neues-passwort-2")]),
    ).toEqual(["fulfilled", "rejected"]);
    expect((await storage.loadManager(doc.userId))?.sessionVersion).toBe(1);
  });
});

describe("Storage", () => {
  it("wirft bei unlesbaren Daten, statt sie als leer zu behandeln", async () => {
    await writeFile(
      join(process.env.FM_LOCAL_DATA_DIR!, "league.json.enc"),
      "kaputt",
    );
    await expect(storage.loadLeague()).rejects.toThrow(
      "league.json.enc nicht lesbar",
    );
  });
});
