import { expect, test, type Page } from "@playwright/test";

/**
 * Oberfläche auf emulierten Handys (Projekte iphone-15, iphone-se, pixel-7, galaxy-s8 in
 * playwright.config.ts). Läuft nach den Abläufen mit Zustand: der Admin hat dann einen Kader.
 * Screenshots landen in test-results/devices/<Gerät>/ zur Sichtprüfung.
 */

const PAGES = [
  ["team", "/team"],
  ["markt", "/markt"],
  ["spieltag", "/spieltag"],
  ["tabelle", "/tabelle"],
  ["historie", "/historie"],
  ["optionen", "/einstellungen"],
] as const;

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("E-Mail").fill("admin@e2e.test");
  await page.getByLabel("Passwort").fill("flutlicht-an");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page).toHaveURL(/\/team$/);
});

/** Texte, die einzeilig sein müssen, laufen nicht über und brechen nicht um. */
async function expectSingleLine(page: Page) {
  const bad = await page.evaluate(() => {
    const visible = (sel: string) =>
      [...document.querySelectorAll<HTMLElement>(sel)].filter(
        (e) => e.offsetParent !== null,
      );
    const textRects = (e: HTMLElement) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      return { all: [...r.getClientRects()], box: r.getBoundingClientRect() };
    };
    // Umbruch = ein Textstück liegt ganz unter einem anderen (verschieden große Schrift in
    // einer Zeile überlappt sich vertikal); zu breit = Text breiter als sein Kasten.
    const wraps = (e: HTMLElement) => {
      const rs = textRects(e).all.filter((q) => q.width > 0);
      return rs.some((a) => rs.some((b) => b.top >= a.bottom - 1));
    };
    const tooWide = (e: HTMLElement) =>
      textRects(e).box.width > e.getBoundingClientRect().width + 1;
    // Untere Navigation: mindestens 12 px zum Bildschirmrand (runde iPhone-Ecken).
    const nearEdge = (e: HTMLElement) => {
      const { left, right } = textRects(e).box;
      return left < 12 || window.innerWidth - right < 12;
    };
    return [
      ...visible('nav[aria-label="Hauptnavigation"] a').filter(
        (e) => tooWide(e) || nearEdge(e),
      ),
      ...visible(
        "header.hero-bg .whitespace-nowrap, header.hero-bg .tabular-nums",
      ).filter((e) => wraps(e) || tooWide(e)),
    ].map((e) => (e.textContent ?? "").trim().slice(0, 30));
  });
  expect(bad, `umbrechend/überlaufend: ${bad.join(" | ")}`).toEqual([]);
}

/** Nichts ragt seitlich über den Bildschirm hinaus. */
async function expectNoHorizontalScroll(page: Page) {
  const [scroll, width] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  expect(scroll).toBeLessThanOrEqual(width);
}

test("Hauptseiten: kein seitliches Scrollen, Navigation sichtbar", async ({
  page,
}, info) => {
  // Sechs Seiten nacheinander: auf langsamen CI-Maschinen mehr Zeit als die üblichen 30 s.
  test.setTimeout(120_000);
  for (const [name, path] of PAGES) {
    await page.goto(path);
    // Auf den Seitentitel warten statt auf Netzwerkruhe: der Produktions-Build lädt in
    // Chromium die Navigationsziele vor, „networkidle“ kommt dort spät oder gar nicht.
    await expect(page.locator("header.hero-bg h1")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(
      page.getByRole("navigation", { name: "Hauptnavigation" }).first(),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectSingleLine(page);
    await page.screenshot({
      path: `test-results/devices/${info.project.name}/${name}.png`,
    });
  }
});

test("Team: Formationsleiste einzeilig, Auswahl lässt das Spielfeld sichtbar", async ({
  page,
}, info) => {
  const buttons = page
    .getByRole("group", { name: "Formation wählen" })
    .getByRole("button");
  await expect(buttons).toHaveCount(5);
  for (const b of await buttons.all()) {
    const fits = await b.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        el.getBoundingClientRect().height <= 48,
    );
    expect(fits, `${await b.textContent()} passt nicht`).toBe(true);
  }

  await page.getByTestId("player-token").first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  const { height } = (await sheet.boundingBox())!;
  const viewport = page.viewportSize()!;
  // Kompaktes Sheet: höchstens ein Drittel des Bildschirms.
  expect(height).toBeLessThan(viewport.height / 3);
  await page.screenshot({
    path: `test-results/devices/${info.project.name}/team-auswahl.png`,
  });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("Team: Fünferreihen passen auf den Bildschirm, ohne sich zu überlappen", async ({
  page,
}, info) => {
  const formations = page.getByRole("group", { name: "Formation wählen" });
  for (const [formation, label] of [
    ["3-5-2", "Mittelfeld"],
    ["5-3-2", "Abwehr"],
  ] as const) {
    const button = formations.getByRole("button", { name: formation });
    // Solange die letzte Änderung speichert, nimmt die Seite keinen Tipp an.
    await expect(async () => {
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true", {
        timeout: 1_000,
      });
    }).toPass({ timeout: 15_000 });
    const row = page.locator(
      `[data-testid=player-token][aria-label*="${label}"]`,
    );
    await expect(row).toHaveCount(5);
    // Längster Gegner der Liga in allen Plätzen: So hängt der Test nicht am Spielplan.
    await row.getByTestId("token-club").evaluateAll((els) => {
      for (const el of els) el.textContent = "Leverkusen";
    });
    await expect(async () => {
      // Erst messen, wenn das Einploppen vorbei ist: Vorher sind die Spieler kleiner.
      await page
        .getByTestId("player-token")
        .evaluateAll((tokens) =>
          Promise.all(
            tokens
              .flatMap((t) => t.getAnimations({ subtree: true }))
              .map((a) => a.finished),
          ).then(() => undefined),
        );
      // Gemessen wird, was man sieht: Foto, Abzeichen, Schild und Unterzeile.
      const boxes = await row.evaluateAll((tokens) =>
        tokens.map((t) => {
          const r = [t, ...t.querySelectorAll("*")]
            .map((e) => e.getBoundingClientRect())
            .filter((x) => x.width > 0); // ohne Ausgeblendetes
          return {
            left: Math.min(...r.map((x) => x.left)),
            right: Math.max(...r.map((x) => x.right)),
          };
        }),
      );
      const width = page.viewportSize()!.width;
      expect(boxes[0]!.left).toBeGreaterThanOrEqual(0);
      expect(boxes[4]!.right).toBeLessThanOrEqual(width);
      // Die Abzeichen ragen absichtlich etwas heraus, mehr als 4 px Überlappung stört.
      for (let i = 1; i < boxes.length; i++)
        expect(boxes[i]!.left).toBeGreaterThan(boxes[i - 1]!.right - 4);
    }).toPass({ timeout: 10_000 });
    await page.screenshot({
      path: `test-results/devices/${info.project.name}/team-${formation}.png`,
    });
  }
});

test("Team: rote Badges nach ungültigem Tausch verschwinden wieder", async ({
  page,
}) => {
  // Torhüter der Startelf gegen einen Feldspieler auf der Bank: nicht erlaubt.
  await page
    .locator('[data-testid=player-token][aria-label*="Torhüter"]')
    .click();
  await page.getByTestId("bench-card").nth(1).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Torhüter" }),
  ).toBeVisible();
  const errors = page.locator('[data-state="error"]');
  await expect(errors).toHaveCount(2);
  await expect(errors).toHaveCount(0, { timeout: 3000 });
});

test("App installieren: Knopf öffnet die Schritte oder den Dialog des Browsers", async ({
  page,
  context,
}, info) => {
  const iphone = info.project.name.startsWith("iphone");
  await page.getByRole("link", { name: "Optionen", exact: true }).click();
  const settings = page.getByRole("region", { name: "App installieren" });
  await expect(settings).toBeVisible();

  await context.clearCookies();
  await page.goto("/login");
  const login = page.getByRole("region", { name: "App installieren" });
  const button = login.getByRole("button", { name: "App installieren" });
  // Ohne Angebot des Browsers klappt der Knopf die Schritte auf.
  await button.click();
  if (iphone) {
    await expect(login).toContainText("Zum Home-Bildschirm");
  } else {
    await expect(login).toContainText("Browsermenü");
    // Chrome bietet die Installation an (hier simuliert): Knopf öffnet den Dialog.
    await page.evaluate(() => {
      const w = window as unknown as { promptCalls: number };
      w.promptCalls = 0;
      const event = Object.assign(new Event("beforeinstallprompt"), {
        prompt: async () => void w.promptCalls++,
        userChoice: Promise.resolve({ outcome: "accepted" }),
      });
      window.dispatchEvent(event);
    });
    await expect(login).not.toContainText("Browsermenü");
    await button.click();
    await expect(
      page.getByRole("status").filter({ hasText: "Home-Bildschirm" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { promptCalls: number }).promptCalls,
      ),
    ).toBe(1);
    // Das Angebot gilt einmal: danach wieder die Schritte.
    await expect(login).toContainText("Browsermenü");
  }
  await page.screenshot({
    path: `test-results/devices/${info.project.name}/login-installieren.png`,
    fullPage: true,
  });
});

test("App installieren: Angebot vor dem Start der Seite geht nicht verloren", async ({
  page,
  context,
}, info) => {
  test.skip(
    info.project.name.startsWith("iphone"),
    "Safari kennt kein Angebot",
  );
  await context.clearCookies();
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () =>
      window.dispatchEvent(
        Object.assign(new Event("beforeinstallprompt"), {
          prompt: async () => {},
          userChoice: Promise.resolve({ outcome: "accepted" }),
        }),
      ),
    );
  });
  await page.goto("/login");
  await page
    .getByRole("region", { name: "App installieren" })
    .getByRole("button", { name: "App installieren" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Home-Bildschirm" }),
  ).toBeVisible();
});

test.describe("am Computer", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    hasTouch: false,
    isMobile: false,
  });

  test("App installieren: ohne Angebot Hinweis aufs Handy", async ({
    page,
    context,
  }) => {
    await context.clearCookies();
    await page.goto("/login");
    const login = page.getByRole("region", { name: "App installieren" });
    await login.getByRole("button", { name: "App installieren" }).click();
    await expect(login).toContainText("auf deinem Handy");
  });
});
