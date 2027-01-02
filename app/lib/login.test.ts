import { afterEach, describe, expect, it, vi } from "vitest";
import { login } from "./login";

const UNAVAILABLE =
  "Die Anmeldung geht gerade nicht. Bitte versuche es gleich noch einmal.";

const form = new FormData();
form.set("email", "a@b.de");
form.set("password", "geheim");

/** Erst die Antwort auf /csrf, dann die auf den Login selbst. */
function stubAnswers(callback: () => Response) {
  const fetch = vi
    .fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ csrfToken: "tok" }))
    .mockImplementationOnce(async () => callback());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const url = (path: string) => () =>
  Response.json({ url: `https://app.test${path}` });

afterEach(() => vi.unstubAllGlobals());

describe("login", () => {
  it("meldet mit CSRF-Token an und liefert null", async () => {
    const fetch = stubAnswers(url("/"));
    expect(await login(form)).toBeNull();
    const [path, init] = fetch.mock.calls[1]!;
    expect(path).toBe("/api/auth/callback/credentials");
    expect(JSON.parse(init!.body as string)).toEqual({
      email: "a@b.de",
      password: "geheim",
      csrfToken: "tok",
    });
  });

  it("falsche Zugangsdaten", async () => {
    stubAnswers(url("/login?error=CredentialsSignin&code=credentials"));
    expect(await login(form)).toBe("E-Mail oder Passwort stimmen nicht.");
  });

  it("Sperre nach zu vielen Versuchen", async () => {
    stubAnswers(() =>
      Response.json({ error: "Zu viele Versuche." }, { status: 429 }),
    );
    expect(await login(form)).toBe(
      "Zu viele Versuche. Bitte warte 15 Minuten.",
    );
  });

  it("Sperre des Kontos nach zu vielen Versuchen", async () => {
    stubAnswers(url("/login?error=CredentialsSignin&code=too-many"));
    expect(await login(form)).toBe(
      "Zu viele Versuche. Bitte warte 15 Minuten.",
    );
  });

  it("Datenbankfehler ist kein falsches Passwort", async () => {
    stubAnswers(url("/api/auth/error?error=Configuration"));
    expect(await login(form)).toBe(UNAVAILABLE);
  });

  it("Fehlerseite statt JSON", async () => {
    stubAnswers(() => new Response("kaputt", { status: 500 }));
    expect(await login(form)).toBe(UNAVAILABLE);
  });

  it("kein Netz", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await login(form)).toBe(UNAVAILABLE);
  });
});
