import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(async () => {
  vi.stubEnv("FM_LOCAL_DATA_DIR", await mkdtemp(join(tmpdir(), "fm-session-")));
  vi.stubEnv("APP_ENCRYPTION_SECRET", "test-secret-00000000000000000000");
});

// Statt des Cookies: das, was NextAuth aus dem JWT macht (Callbacks aus auth.config).
let token: Record<string, unknown> | null = null;
vi.mock("next-auth", () => ({
  CredentialsSignin: class extends Error {},
  default: () => ({
    auth: async () =>
      token &&
      authConfig.callbacks.session({ session: { user: {} }, token } as never),
  }),
}));

const { authConfig } = await import("@/lib/auth.config");
const { authorizeCredentials } = await import("@/lib/auth");
const { resetPassword } = await import("@/lib/accounts");
const { withAdmin, withUser } = await import("@/lib/api-route");
const { hashPassword } = await import("@/lib/password");
const { sessionManager } = await import("@/lib/session-manager");
const storage = await import("@/lib/storage");
const { saveDoc } = await import("@/test/fixtures");

const NOW = new Date("2026-10-02T10:00:00Z");
const EMAIL = "tom@example.org";

async function login(password: string) {
  const user = await authorizeCredentials({ email: EMAIL, password });
  token = (await authConfig.callbacks.jwt({
    token: {},
    user,
  } as never)) as never;
}

async function account() {
  const doc = await saveDoc({
    passwordHash: await hashPassword("altes-passwort"),
  });
  await storage.saveEmailIndex({ [EMAIL]: doc.userId });
  return doc;
}

const status = async () => {
  const route = withUser(() => Response.json({ ok: true }));
  return (await route(new Request("http://x/api/standings"))).status;
};

describe("Session gegen das Manager-Dokument", () => {
  it("gilt nach der Anmeldung, ohne Session nicht", async () => {
    const doc = await account();
    token = null;
    expect(await status()).toBe(401);
    await login("altes-passwort");
    expect(await status()).toBe(200);
    expect((await sessionManager())?.userId).toBe(doc.userId);
  });

  it("endet mit einem Passwort-Reset; die neue Anmeldung gilt", async () => {
    const doc = await account();
    await login("altes-passwort");
    await storage.saveLeague({
      invites: [],
      resets: [
        { code: "RSET2345", userId: doc.userId, createdAt: NOW.toISOString() },
      ],
    });
    await resetPassword(
      { email: EMAIL, code: "RSET2345", password: "neues-passwort" },
      NOW,
    );
    expect(await status()).toBe(401);
    expect(await sessionManager()).toBeNull();
    await login("neues-passwort");
    expect(await status()).toBe(200);
  });

  it("endet, wenn das Konto gelöscht ist", async () => {
    const doc = await account();
    await login("altes-passwort");
    await storage.deleteManager(doc.userId);
    expect(await status()).toBe(401);
  });

  it("lässt Sessions von vor der Einführung weiter gelten", async () => {
    const doc = await account();
    token = { uid: doc.userId, role: "player" };
    expect(await status()).toBe(200);
  });

  it("nimmt Admins die Rolle, sobald ihre Adresse nicht mehr in ADMIN_EMAILS steht", async () => {
    const doc = await account();
    await storage.saveManager({ ...doc, role: "admin" });
    token = { uid: doc.userId, role: "admin" };
    vi.stubEnv("ADMIN_EMAILS", `Alex@Example.org, ${EMAIL}`);
    expect((await sessionManager())?.role).toBe("admin");
    vi.stubEnv("ADMIN_EMAILS", "alex@example.org");
    expect((await sessionManager())?.role).toBe("player");
  });

  it("withAdmin prüft die Rolle am Dokument, nicht am Token", async () => {
    const doc = await account();
    vi.stubEnv("ADMIN_EMAILS", EMAIL);
    token = { uid: doc.userId, role: "admin" };
    const route = withAdmin(() => Response.json({ ok: true }));
    const call = async () =>
      (await route(new Request("http://x/api/admin/x"))).status;
    expect(await call()).toBe(403);
    await storage.saveManager({ ...doc, role: "admin" });
    expect(await call()).toBe(200);
  });
});
