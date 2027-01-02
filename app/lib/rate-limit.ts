// Übernommen aus Workgrid lib/rate-limit.ts, angepasst: Prefix fm-rl, zusätzliches
// Limit für Login/Registrierung/Reset (10 Versuche pro 15 Min. pro IP, KONZEPT 8.3).
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

/**
 * - Mit Upstash-Zugangsdaten: verteiltes Sliding Window über alle Instanzen.
 * - Ohne: In-Memory-Fallback (best effort pro Instanz, für lokale Entwicklung).
 */
export type LimitKind = "api" | "auth" | "account";

const AUTH_MAX = Number(process.env.AUTH_RATE_LIMIT ?? 10);

const LIMITS: Record<
  LimitKind,
  { max: number; windowMs: number; window: `${number} m` }
> = {
  api: {
    max: Number(process.env.RATE_LIMIT_PER_MIN ?? 100),
    windowMs: 60_000,
    window: "1 m",
  },
  auth: {
    max: AUTH_MAX,
    windowMs: 15 * 60_000,
    window: "15 m",
  },
  // Je Konto statt je IP, sonst vervielfachen viele Adressen die Versuche. Höher als je IP:
  // Eine einzelne Adresse soll niemanden aussperren können.
  account: {
    max: 3 * AUTH_MAX,
    windowMs: 15 * 60_000,
    window: "15 m",
  },
};

const PREFIXES: Record<LimitKind, string> = {
  api: "fm-rl",
  auth: "fm-rl-auth",
  account: "fm-rl-account",
};

const upstash = new Map<LimitKind, Ratelimit | null>();

function getUpstash(kind: LimitKind): Ratelimit | null {
  if (upstash.has(kind)) return upstash.get(kind)!;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  const limiter =
    url && token
      ? new Ratelimit({
          redis: new Redis({ url, token }),
          limiter: Ratelimit.slidingWindow(
            LIMITS[kind].max,
            LIMITS[kind].window,
          ),
          prefix: PREFIXES[kind],
          analytics: false,
        })
      : null;
  upstash.set(kind, limiter);
  return limiter;
}

// In-Memory-Fallback
const hits = new Map<string, number[]>();

function memoryLimited(kind: LimitKind, id: string): boolean {
  const { max, windowMs } = LIMITS[kind];
  const key = `${kind}:${id}`;
  const now = Date.now();
  const timestamps = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
  timestamps.push(now);
  hits.set(key, timestamps);
  if (hits.size > 5000) {
    hits.forEach((ts, k) => {
      if (ts.every((t) => t <= now - windowMs)) hits.delete(k);
    });
  }
  return timestamps.length > max;
}

/** true, wenn die IP (bei `account`: das Konto) das Limit der Art überschritten hat. */
export async function isRateLimited(
  id: string,
  kind: LimitKind = "api",
): Promise<boolean> {
  const limiter = getUpstash(kind);
  if (!limiter) return memoryLimited(kind, id);
  const { success, reason } = await limiter.limit(id);
  // Antwortet Redis nicht rechtzeitig, lässt die Bibliothek alles durch. Für Passwörter und
  // Codes zählt dann wenigstens diese Instanz selbst.
  if (reason === "timeout" && kind !== "api") return memoryLimited(kind, id);
  return !success;
}

/**
 * true nach zu vielen Anmelde- oder Reset-Versuchen für eine E-Mail-Adresse, egal von welcher
 * IP. Zählt auch unbekannte Adressen, sonst verriete das Limit, wer ein Konto hat. Im
 * Schlüssel steht nur der Hash: Adressen liegen in Redis sonst nirgends im Klartext.
 */
export async function isAccountLimited(
  action: "login" | "reset",
  email: string,
): Promise<boolean> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(email),
  );
  const hash = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return isRateLimited(`${action}:${hash}`, "account");
}

/** POST-Routen mit dem strengen Auth-Limit. */
export const AUTH_LIMITED_PATHS = [
  "/api/auth/callback/credentials",
  "/api/auth/register",
  "/api/auth/reset",
] as const;
