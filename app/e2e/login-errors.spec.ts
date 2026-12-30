import { expect, test } from "@playwright/test";

/**
 * Scheitert die Anmeldung, nennt die Seite den richtigen Grund und bleibt bedienbar.
 * Läuft auf denselben emulierten Handys wie devices.spec.ts, braucht aber kein Konto.
 */

// Im Produktions-Build (CI) ist der Service Worker aktiv; in WebKit gehen Anfragen dann an
// page.route vorbei zum echten Server.
test.use({ serviceWorkers: "block" });

/** Antworten, wie sie Middleware und NextAuth in diesen Fällen liefern. */
const LOGIN_FAILURES = [
  {
    name: "zu viele Versuche",
    path: "**/api/auth/callback/credentials*",
    status: 429,
    json: { error: "Zu viele Versuche. Bitte warte etwas." },
    message: "Zu viele Versuche. Bitte warte 15 Minuten.",
  },
  {
    name: "Datenbank fällt beim Prüfen aus",
    path: "**/api/auth/callback/credentials*",
    status: 200,
    json: { url: "http://localhost/api/auth/error?error=Configuration" },
    message:
      "Die Anmeldung geht gerade nicht. Bitte versuche es gleich noch einmal.",
  },
  {
    name: "Server antwortet gar nicht richtig",
    path: "**/api/auth/{csrf,providers,callback/credentials}*",
    status: 500,
    json: {},
    message:
      "Die Anmeldung geht gerade nicht. Bitte versuche es gleich noch einmal.",
  },
];

for (const { name, path, status, json, message } of LOGIN_FAILURES) {
  test(`Login meldet den richtigen Grund: ${name}`, async ({ page }, info) => {
    await page.route(path, (route) => route.fulfill({ status, json }));
    await page.goto("/login");
    await page.getByLabel("E-Mail").fill("admin@e2e.test");
    await page.getByLabel("Passwort").fill("flutlicht-an");
    await page.getByRole("button", { name: "Anmelden" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(message);
    await expect(page.getByRole("button", { name: "Anmelden" })).toBeEnabled();
    await expect(page).toHaveURL(/\/login$/);
    await page.screenshot({
      path: `test-results/devices/${info.project.name}/login-fehler-${status}.png`,
    });
  });
}
