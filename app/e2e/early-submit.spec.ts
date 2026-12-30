import { expect, test } from "@playwright/test";

/**
 * Wer ein Formular abschickt, bevor das JavaScript der Seite läuft, darf sein Passwort
 * nicht in der Adresse wiederfinden (Browserverlauf, Server-Logs).
 */

// Mit Service Worker gehen Anfragen in WebKit an page.route vorbei (siehe login-errors.spec.ts).
test.use({ serviceWorkers: "block" });

const FORMS = [
  ["/login", "Passwort", "Anmelden"],
  ["/registrieren", "Passwort", "Konto anlegen"],
  ["/passwort-reset", "Neues Passwort", "Passwort ändern"],
] as const;

for (const [path, field, button] of FORMS) {
  test(`Zu früh abgeschickt, Passwort bleibt aus der Adresse: ${path}`, async ({
    page,
  }) => {
    // Skripte zurückhalten wie bei langsamem Netz: Die Seite steht, reagiert aber noch nicht.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/_next/static/**/*.js*", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(path, { waitUntil: "commit" });

    const submit = page.getByRole("button", { name: button });
    const password = page.getByLabel(field);
    await password.fill("geheim-geheim");
    await password.press("Enter");
    await submit.click({ force: true });
    await expect(submit).toBeDisabled();
    // Zweite Absicherung, falls der Browser das Formular doch selbst abschickt.
    await expect(page.locator("form")).toHaveAttribute("method", "post");
    expect(new URL(page.url()).search).toBe("");

    // Sobald die Skripte da sind, geht es normal weiter; die Eingabe bleibt stehen.
    release();
    await expect(submit).toBeEnabled();
    await expect(password).toHaveValue("geheim-geheim");
    expect(new URL(page.url()).search).toBe("");
  });
}
