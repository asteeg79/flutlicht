// Übernommen aus Workgrid middleware.ts, angepasst: Matcher für die Routen von
// Flutlicht, strenges Limit für Login, Registrierung und Reset (KONZEPT 8.3).
// Der Domain-Redirect liegt in next.config.js (redirects).
// Bleibt bewusst middleware.ts statt proxy.ts: proxy läuft nur auf Node.js, die
// Middleware auf der Edge ohne Kaltstart (docs/entscheidungen.md, 03.11. und 04.11.).
import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/lib/auth.config";
import { clientIp } from "@/lib/client-ip";
import { AUTH_LIMITED_PATHS, isRateLimited } from "@/lib/rate-limit";
import { isPublicApiPath } from "@/lib/public-api-paths";

const { auth } = NextAuth(authConfig);

function tooMany() {
  return NextResponse.json(
    { error: "Zu viele Versuche. Bitte warte etwas." },
    { status: 429, headers: { "Retry-After": "60" } },
  );
}

/**
 * Pfad ohne Prozent-Kodierung, wie ihn der Router liest: /api/auth/%72eset ist dieselbe
 * Route wie /api/auth/reset. Mehrfache Schrägstriche zählen als einer, falls der Router sie
 * zusammenfasst. Kaputte Kodierung beantwortet Next.js selbst mit 400.
 */
function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname).replace(/\/{2,}/g, "/");
  } catch {
    return pathname;
  }
}

// auth() umschließt die Middleware: erst wertet NextAuth den authorized-Callback
// aus (Guard für die App-Seiten), dann steht die Session als req.auth bereit, und
// der API-Riegel unten kann selbst mit 401 JSON antworten.
export default auth(async (req) => {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api")) {
    const ip = clientIp(req.headers);
    if (
      req.method === "POST" &&
      (AUTH_LIMITED_PATHS as readonly string[]).includes(decoded(pathname))
    ) {
      if (await isRateLimited(ip, "auth")) return tooMany();
    }
    // Health nicht: öffentlicher Uptime-Check.
    if (pathname !== "/api/health" && (await isRateLimited(ip)))
      return tooMany();

    // Riegel VOR den Handlern: eine Route, die withUser vergisst, ist trotzdem
    // geschützt. Allowlist in lib/public-api-paths.ts, geprüft von middleware.guard.test.ts.
    if (!isPublicApiPath(pathname) && !req.auth?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  return NextResponse.next();
});

// Next.js liest den Matcher statisch aus: keine Ausdrücke, nur Literale.
// Muss PROTECTED_PREFIXES aus lib/auth.config.ts abdecken (middleware.auth.test.ts).
// Die statische Startseite „/“ braucht keine Middleware und bleibt draußen. Ebenso Tick und
// Lebenszeichen (genau diese zwei Pfade): Sie laufen rund um die Uhr und prüfen ihr
// Bearer-Secret selbst, die Session-Prüfung kostete dort nur CPU-Zeit.
export const config = {
  matcher: [
    "/login",
    "/registrieren",
    "/passwort-reset",
    "/team/:path*",
    "/markt/:path*",
    "/spieltag/:path*",
    "/tabelle/:path*",
    "/spieler/:path*",
    "/einstellungen/:path*",
    "/admin/:path*",
    "/historie/:path*",
    "/api/((?!cron/tick$|scraper/heartbeat$).*)",
  ],
};
