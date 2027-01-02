// Übernommen aus Workgrid lib/storage.ts, angepasst: nur Upstash-REST (kein ioredis),
// Google-Token- und Passkey-Teil entfernt, Manager-Dokument/E-Mail-Index/Liga nach
// demselben Muster, Validierung mit den core-Schemas, lokales Verzeichnis per Env.
import { Redis as UpstashRedis } from "@upstash/redis";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  EmailIndex,
  League,
  ManagerDoc,
  ScraperHeartbeat,
  SystemState,
} from "@fm/core";
import type { z } from "zod";
import { decrypt, encrypt } from "@/lib/crypto";
import { Conflict } from "@/lib/errors";

/**
 * Datenhaltung der Manager (KONZEPT 7.3), je Dokument AES-GCM-verschlüsselt.
 *
 * Backend:
 *  1. Upstash Redis → stark konsistent, das Produktions-Backend.
 *  2. Lokales Dateisystem (FM_LOCAL_DATA_DIR bzw. `.data/`) → Entwicklung/Tests.
 *     NUR wenn kein Redis konfiguriert ist, nie als Ausweiche bei Redis-Fehlern.
 */
interface KvClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<unknown>;
  keys(pattern: string): Promise<string[]>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

// KV_REST_API_* setzt die Vercel-Marketplace-Integration „Upstash for Redis“.
const restUrl =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const restToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const kv: KvClient | null =
  restUrl && restToken
    ? (new UpstashRedis({
        url: restUrl,
        token: restToken,
        // Werte sind verschlüsselte Strings (base64), kein JSON.
        automaticDeserialization: false,
      }) as unknown as KvClient)
    : null;

function localDir(): string {
  return process.env.FM_LOCAL_DATA_DIR ?? path.join(process.cwd(), ".data");
}

// --- Low-level Backend-Abstraktion ---

async function localRead(pathname: string): Promise<string | null> {
  try {
    return await fs.readFile(path.join(localDir(), pathname), "utf8");
  } catch {
    return null;
  }
}

async function localDelete(pathname: string): Promise<void> {
  await fs.rm(path.join(localDir(), pathname), { force: true });
}

async function localWrite(pathname: string, content: string): Promise<void> {
  await fs.mkdir(localDir(), { recursive: true });
  await fs.writeFile(path.join(localDir(), pathname), content, "utf8");
}

// Redis-Fehler werden bewusst NICHT abgefangen: Ein Lese-Fallback sähe aus wie
// "keine Daten" und der nächste Save überschriebe das Konto.
async function backendRead(pathname: string): Promise<string | null> {
  if (!kv) return localRead(pathname);
  return (await kv.get(pathname)) as string | null;
}

async function backendWrite(pathname: string, content: string): Promise<void> {
  if (kv) {
    await kv.set(pathname, content);
    return;
  }
  await localWrite(pathname, content);
}

// Schreibt nur, wenn unter dem Schlüssel noch genau `expected` steht: ein Befehl, atomar.
// Leeres `expected` heißt: Es gibt noch nichts (GET liefert dann false).
const WRITE_IF_UNCHANGED = `if (redis.call("GET", KEYS[1]) or "") == ARGV[1] then
  redis.call("SET", KEYS[1], ARGV[2])
  return 1
end
return 0`;

/** Compare-and-Set: true, wenn geschrieben wurde; false, wenn inzwischen ein anderer Stand dort liegt. */
async function backendWriteIf(
  pathname: string,
  expected: string,
  content: string,
): Promise<boolean> {
  if (kv) {
    const written = await kv.eval(
      WRITE_IF_UNCHANGED,
      [pathname],
      [expected, content],
    );
    return Number(written) === 1;
  }
  // Lokal (Entwicklung, Tests) läuft nur ein Prozess: Vergleichen und Schreiben unter
  // einer Sperre je Datei, sonst lesen zwei gleichzeitige Schreiber denselben Stand.
  return withLocalLock(pathname, async () => {
    if (((await localRead(pathname)) ?? "") !== expected) return false;
    await localWrite(pathname, content);
    return true;
  });
}

const localLocks = new Map<string, Promise<unknown>>();

/** Führt `fn` erst aus, wenn der vorige Aufruf für denselben Schlüssel fertig ist. */
function withLocalLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = localLocks.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  localLocks.set(
    key,
    run.catch(() => undefined),
  );
  return run;
}

async function backendDelete(pathname: string): Promise<void> {
  if (kv) {
    await kv.del(pathname);
    return;
  }
  await localDelete(pathname);
}

interface Entry {
  pathname: string;
  content: string;
}

async function backendListContents(
  prefix: string,
  suffix: string,
): Promise<Entry[]> {
  if (kv) {
    const keys = (await kv.keys(`${prefix}*`)).filter((k) =>
      k.endsWith(suffix),
    );
    // Ein MGET statt je Schlüssel ein GET: ein Befehl im Upstash-Kontingent.
    const contents = keys.length > 0 ? await kv.mget(...keys) : [];
    return keys.flatMap((k, i) => {
      const content = contents[i];
      return content != null ? [{ pathname: k, content }] : [];
    });
  }
  let files: string[];
  try {
    files = await fs.readdir(localDir());
  } catch {
    return [];
  }
  const matching = files.filter(
    (f) => f.startsWith(prefix) && f.endsWith(suffix),
  );
  return Promise.all(
    matching.map(async (f) => ({
      pathname: f,
      content: await fs.readFile(path.join(localDir(), f), "utf8"),
    })),
  );
}

// --- Öffentliche API ---

export function storageBackend(): "redis" | "local" {
  return kv ? "redis" : "local";
}

/**
 * Liest, entschlüsselt und validiert. null NUR, wenn es nicht existiert.
 * Unlesbares wirft: als null sähe es aus wie "leer" und würde überschrieben.
 */
async function readEncrypted<T>(
  pathname: string,
  key: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  return (await readEncryptedVersioned(pathname, key, schema))?.value ?? null;
}

/** Wie readEncrypted, dazu der gespeicherte Geheimtext als Versionsmarke. */
async function readEncryptedVersioned<T>(
  pathname: string,
  key: string,
  schema: z.ZodType<T>,
): Promise<{ value: T; version: string } | null> {
  const encrypted = await backendRead(pathname);
  if (!encrypted) return null;
  try {
    const value = schema.parse(JSON.parse(decrypt(encrypted, key)));
    return { value, version: encrypted };
  } catch (err) {
    throw new Error(`${pathname} nicht lesbar`, { cause: err });
  }
}

async function writeEncrypted<T>(
  pathname: string,
  key: string,
  schema: z.ZodType<T>,
  value: T,
): Promise<void> {
  await backendWrite(
    pathname,
    encrypt(JSON.stringify(schema.parse(value)), key),
  );
}

const UPDATE_ATTEMPTS = 10;

/**
 * Laden, ändern, nur bei unverändertem Stand speichern; sonst von vorn. `change` kann
 * mehrfach laufen. Wirft es, wird nichts gespeichert.
 */
async function updateEncrypted<T>(
  pathname: string,
  key: string,
  schema: z.ZodType<T>,
  empty: T,
  change: (current: T) => T,
): Promise<void> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
    const stored = await readEncryptedVersioned(pathname, key, schema);
    const next = encrypt(
      JSON.stringify(schema.parse(change(stored?.value ?? empty))),
      key,
    );
    if (await backendWriteIf(pathname, stored?.version ?? "", next)) return;
  }
  throw new Conflict("Gerade ist viel los. Bitte versuche es noch einmal.");
}

const USER_DATA_SUFFIX = "-data.json.enc";

function managerPath(userId: string): string {
  return `user-${userId}${USER_DATA_SUFFIX}`;
}

export function loadManager(userId: string): Promise<ManagerDoc | null> {
  return readEncrypted(managerPath(userId), userId, ManagerDoc);
}

export function saveManager(doc: ManagerDoc): Promise<void> {
  return writeEncrypted(managerPath(doc.userId), doc.userId, ManagerDoc, doc);
}

/**
 * Dokument mit Versionsmarke für `saveManagerIfUnchanged`. Die Marke ist der
 * gespeicherte Geheimtext; er ist bei jedem Schreiben anders (zufälliger IV).
 */
export async function loadManagerVersioned(
  userId: string,
): Promise<{ doc: ManagerDoc; version: string } | null> {
  const stored = await readEncryptedVersioned(
    managerPath(userId),
    userId,
    ManagerDoc,
  );
  return stored && { doc: stored.value, version: stored.version };
}

/** Speichert nur, wenn das Dokument seit dem Laden (`version`) unverändert ist. */
export function saveManagerIfUnchanged(
  doc: ManagerDoc,
  version: string,
): Promise<boolean> {
  return backendWriteIf(
    managerPath(doc.userId),
    version,
    encrypt(JSON.stringify(ManagerDoc.parse(doc)), doc.userId),
  );
}

/** Konto löschen (KONZEPT 15.4); den E-Mail-Index räumt der Aufrufer auf. */
export async function deleteManager(userId: string): Promise<void> {
  await backendDelete(managerPath(userId));
}

/** Alle Manager-Dokumente (Tabelle, Tick). Unlesbares wird geloggt und übersprungen. */
export async function listAllManagers(): Promise<ManagerDoc[]> {
  const entries = await backendListContents("user-", USER_DATA_SUFFIX);
  const result: ManagerDoc[] = [];
  for (const { pathname, content } of entries) {
    const match = /^user-(.+)-data\.json\.enc$/.exec(pathname);
    if (!match) continue;
    try {
      result.push(ManagerDoc.parse(JSON.parse(decrypt(content, match[1]!))));
    } catch (err) {
      // pathname ist oben per Regex geprüft, kein fremder Format-String.
      // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring
      console.error(`Konnte ${pathname} nicht lesen:`, err);
    }
  }
  return result;
}

// --- Globale Dokumente, mit konstantem Schlüssel verschlüsselt ---

const EMAIL_INDEX_PATH = "email-index.json.enc";
const EMAIL_INDEX_KEY = "__email_index__";
const LEAGUE_PATH = "league.json.enc";
const LEAGUE_KEY = "__league__";
const SYSTEM_STATE_PATH = "system-state.json.enc";
const SYSTEM_STATE_KEY = "__system_state__";
const SCRAPER_STATUS_PATH = "scraper-status.json.enc";
const SCRAPER_STATUS_KEY = "__scraper_status__";

/** { [emailLower]: userId } */
export async function loadEmailIndex(): Promise<EmailIndex> {
  return (
    (await readEncrypted(EMAIL_INDEX_PATH, EMAIL_INDEX_KEY, EmailIndex)) ?? {}
  );
}

/** Der Schreibweg im Betrieb: Gleichzeitige Änderungen überschreiben sich nicht. */
export function updateEmailIndex(
  change: (index: EmailIndex) => EmailIndex,
): Promise<void> {
  return updateEncrypted(
    EMAIL_INDEX_PATH,
    EMAIL_INDEX_KEY,
    EmailIndex,
    {},
    change,
  );
}

/** Überschreibt ungeprüft: nur für Testdaten, sonst `updateEmailIndex`. */
export function saveEmailIndex(index: EmailIndex): Promise<void> {
  return writeEncrypted(EMAIL_INDEX_PATH, EMAIL_INDEX_KEY, EmailIndex, index);
}

const EMPTY_LEAGUE: League = { invites: [], resets: [] };

export async function loadLeague(): Promise<League> {
  return (await readEncrypted(LEAGUE_PATH, LEAGUE_KEY, League)) ?? EMPTY_LEAGUE;
}

/** Der Schreibweg im Betrieb: Jeder Code zählt nur einmal, auch bei gleichzeitigen Anfragen. */
export function updateLeague(
  change: (league: League) => League,
): Promise<void> {
  return updateEncrypted(LEAGUE_PATH, LEAGUE_KEY, League, EMPTY_LEAGUE, change);
}

/** Überschreibt ungeprüft: nur für Testdaten, sonst `updateLeague`. */
export function saveLeague(league: League): Promise<void> {
  return writeEncrypted(LEAGUE_PATH, LEAGUE_KEY, League, league);
}

/** Tick-Idempotenz: ausgeführte Aktionen (KONZEPT 9). */
export async function loadSystemState(): Promise<SystemState> {
  return (
    (await readEncrypted(SYSTEM_STATE_PATH, SYSTEM_STATE_KEY, SystemState)) ?? {
      done: {},
    }
  );
}

export function saveSystemState(state: SystemState): Promise<void> {
  return writeEncrypted(
    SYSTEM_STATE_PATH,
    SYSTEM_STATE_KEY,
    SystemState,
    state,
  );
}

/**
 * Letztes Lebenszeichen des Heim-Rechners mit seinem Stand; null, solange er sich nie
 * gemeldet hat. Eigenes Dokument: im system-state überschrieben sich Tick und Meldung
 * gegenseitig.
 */
export function loadScraperHeartbeat(): Promise<ScraperHeartbeat | null> {
  return readEncrypted(
    SCRAPER_STATUS_PATH,
    SCRAPER_STATUS_KEY,
    ScraperHeartbeat,
  );
}

export function saveScraperHeartbeat(beat: ScraperHeartbeat): Promise<void> {
  return writeEncrypted(
    SCRAPER_STATUS_PATH,
    SCRAPER_STATUS_KEY,
    ScraperHeartbeat,
    beat,
  );
}
