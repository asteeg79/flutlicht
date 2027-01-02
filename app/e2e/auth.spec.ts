import { expect, request, test } from "@playwright/test";
import { seed } from "./run-seed";

/**
 * Abnahme M5: mit Einladungscode registrieren → einloggen → ausloggen → mit
 * Reset-Code neues Passwort setzen. Ungültige Codes werden abgewiesen, /api/*
 * ohne Session liefert 401 JSON.
 */

const EMAIL = "tom@e2e.test";
const PASSWORD = "flutlicht-an";
const NEW_PASSWORD = "flutlicht-aus";

test.describe.configure({ mode: "serial" });

test("Anleitung ohne Konto lesen: Login → Kapitel → Zurück schließt", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Wie läuft Flutlicht?" }).click();
  await expect(page).toHaveURL(/\/login\?anleitung=idee$/);
  const guide = page.getByTestId("guide");
  await expect(guide).toBeVisible();
  await guide.getByRole("button", { name: "Weiter: Startklar" }).click();
  await expect(page).toHaveURL(/anleitung=start$/);
  // Installation für beide Geräte, auch ohne Konto lesbar.
  await expect(page.getByText("So installierst du die App:")).toBeVisible();
  await expect(page.getByText(/^iPhone: Flutlicht in Safari/)).toBeVisible();
  await expect(page.getByText(/^Android: Flutlicht in Chrome/)).toBeVisible();
  await page
    .getByText("So installierst du die App:")
    .evaluate((el) => el.scrollIntoView());
  await page.screenshot({ path: "test-results/anleitung-installieren.png" });
  await guide.getByRole("button", { name: "Punkte", exact: true }).click();
  await expect(guide.getByRole("heading", { name: "Punkte" })).toBeVisible();
  // Kapitelwechsel ersetzen den Verlaufseintrag: ein Zurück schließt den Dialog.
  await page.goBack();
  await expect(guide).toHaveCount(0);
  await expect(page).toHaveURL(/\/login$/);
});

test("Registrieren mit Einladungscode, ungültiger Code wird abgewiesen", async ({
  page,
}) => {
  seed("invite", "E2E2TEST");
  await page.goto("/registrieren");
  await page.getByLabel("Einladungscode").fill("FALSCH22");
  await page.getByLabel("E-Mail").fill(EMAIL);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByLabel("Anzeigename").fill("Tom");
  await page.getByLabel("Teamname").fill("Flutlicht FC");
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "Der Einladungscode ist ungültig oder schon benutzt.",
  );

  await page.getByLabel("Einladungscode").fill("e2e2test");
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  // Erster Besuch: Die Anleitung öffnet sich einmal von selbst, Esc schließt sie.
  await expect(page).toHaveURL(/\/team\?anleitung=idee$/);
  const guide = page.getByRole("dialog", { name: "Die Idee" });
  await expect(guide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guide).toHaveCount(0);
  await expect(page).toHaveURL(/\/team$/);
  await expect(
    page.getByRole("heading", { name: "Flutlicht FC" }),
  ).toBeVisible();
});

test("Abmelden und wieder anmelden", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill(EMAIL);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(/\/team$/);

  // Startseite (start_url der PWA) führt mit Session zum Team …
  await page.goto("/");
  await expect(page).toHaveURL(/\/team$/);

  await page.getByRole("link", { name: "Optionen" }).click();
  await page.evaluate(async () => {
    localStorage.setItem("flutlicht-live-x-1", "{}");
    const cache = await caches.open("fm-v2");
    await cache.put("/markt", new Response("gespeicherte Seite"));
  });
  await page.getByRole("button", { name: "Abmelden" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Der Browser behält nichts vom Konto: weder Live-Stand noch gespeicherte Seiten.
  expect(
    await page.evaluate(async () => [
      localStorage.getItem("flutlicht-live-x-1"),
      (await caches.match("/markt")) ?? null,
    ]),
  ).toEqual([null, null]);

  await page.goto("/team");
  await expect(page).toHaveURL(/\/login/);
  // … und ohne Session zur Anmeldung.
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});

test("Passwort mit Reset-Code ändern, falscher Code wird abgewiesen", async ({
  page,
  browser,
}) => {
  // Zweites Gerät, mit dem alten Passwort angemeldet.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto("/login");
  await otherPage.getByLabel("E-Mail").fill(EMAIL);
  await otherPage.getByLabel("Passwort").fill(PASSWORD);
  await otherPage.getByRole("button", { name: "Anmelden" }).click();
  await expect(otherPage).toHaveURL(/\/team$/);
  expect((await other.request.get("/api/me")).status()).toBe(200);

  seed("reset", EMAIL, "RSET2345");
  await page.goto("/passwort-reset");
  await page.getByLabel("E-Mail").fill(EMAIL);
  await page.getByLabel("Reset-Code").fill("FALSCH22");
  await page.getByLabel("Neues Passwort").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Passwort ändern" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText(
    "E-Mail oder Reset-Code passen nicht.",
  );

  await page.getByLabel("Reset-Code").fill("RSET2345");
  await page.getByRole("button", { name: "Passwort ändern" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("E-Mail").fill(EMAIL);
  await page.getByLabel("Passwort").fill(PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText(
    "E-Mail oder Passwort stimmen nicht.",
  );

  await page.getByLabel("Passwort").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(/\/team$/);

  // Der Reset hat das zweite Gerät abgemeldet, Seiten wie API.
  expect((await other.request.get("/api/me")).status()).toBe(401);
  await otherPage.goto("/team");
  await expect(otherPage).toHaveURL(/\/login/);
  await other.close();
});

test("/api/* ohne Session liefert 401 JSON", async ({ baseURL }) => {
  const api = await request.newContext({ baseURL });
  for (const path of ["/api/me", "/api/irgendwas"]) {
    const res = await api.get(path);
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  }
  expect((await api.get("/api/health")).status()).toBe(200);
  await api.dispose();
});
