// Registrierung mit Einladungscode und Passwort-Reset mit Admin-Code (KONZEPT 8.2, 8.3).
import { randomUUID } from "node:crypto";
import {
  findInvite,
  findReset,
  matchdayCalendar,
  newManagerState,
  type ManagerDoc,
} from "@fm/core";
import { z } from "zod";
import { isAdminEmail } from "@/lib/admin-email";
import {
  ApiError,
  BadRequest,
  Conflict,
  parse,
  TooManyRequests,
} from "@/lib/errors";
import { finals, gameData } from "@/lib/game-data";
import {
  updateManager,
  updateManagers,
  type WriteOptions,
} from "@/lib/manager-writes";
import { hashPassword, MIN_PASSWORD_LENGTH } from "@/lib/password";
import { isAccountLimited } from "@/lib/rate-limit";
import {
  deleteManager,
  loadEmailIndex,
  loadLeague,
  loadManager,
  saveManager,
  updateEmailIndex,
  updateLeague,
} from "@/lib/storage";

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Bitte gib eine gültige E-Mail-Adresse ein."));
const Password = z
  .string()
  .min(
    MIN_PASSWORD_LENGTH,
    `Das Passwort braucht mindestens ${MIN_PASSWORD_LENGTH} Zeichen.`,
  );
/** Name mit Meldungen im richtigen Fall: „einen Anzeigenamen“, „der Anzeigename“. */
const Name = (accusative: string, nominative: string) =>
  z
    .string()
    .trim()
    .min(1, `Bitte gib einen ${accusative} ein.`)
    .max(40, `Der ${nominative} darf höchstens 40 Zeichen haben.`);

const Profile = {
  displayName: Name("Anzeigenamen", "Anzeigename"),
  teamName: Name("Teamnamen", "Teamname"),
};

export const RegisterInput = z.object({
  email: Email,
  password: Password,
  ...Profile,
  inviteCode: z.string().optional(),
});

export const ProfileInput = z.object(Profile);

export const ResetInput = z.object({
  email: Email,
  code: z.string(),
  password: Password,
});

const INVALID_INVITE = "Der Einladungscode ist ungültig oder schon benutzt.";
const EMAIL_TAKEN = "Für diese E-Mail-Adresse gibt es schon ein Konto.";
const INVALID_RESET =
  "E-Mail oder Reset-Code passen nicht. Codes gelten 24 Stunden und nur einmal.";

/**
 * Legt einen Manager an. Nur das allererste Konto kommt als Admin (ADMIN_EMAILS) ohne
 * Einladungscode hinein, denn Codes erzeugt nur der Admin. Danach braucht jeder einen:
 * Niemand prüft, ob die E-Mail-Adresse dem gehört, der sie eintippt.
 */
export async function registerManager(
  raw: unknown,
  now: Date,
): Promise<ManagerDoc> {
  const input = parse(RegisterInput, raw);
  const index = await loadEmailIndex();
  const admin = isAdminEmail(input.email);
  const league = await loadLeague();
  const invite = input.inviteCode
    ? findInvite(league, input.inviteCode)
    : undefined;
  const firstAdmin = admin && Object.keys(index).length === 0;
  if (!firstAdmin && !invite) throw new BadRequest(INVALID_INVITE);
  // Erst nach dem Code: Ohne ihn erfährt niemand, wer hier ein Konto hat.
  if (index[input.email]) throw new Conflict(EMAIL_TAKEN);

  const at = now.toISOString();
  const firstMatchday = matchdayCalendar(
    gameData.fixtures,
    finals(),
  ).firstMatchdayFor(now, gameData.season.firstScoredMatchday);
  const doc: ManagerDoc = {
    userId: randomUUID(),
    email: input.email,
    displayName: input.displayName,
    teamName: input.teamName,
    passwordHash: await hashPassword(input.password),
    role: admin ? "admin" : "player",
    createdAt: at,
    updatedAt: at,
    ...newManagerState(firstMatchday, gameData.season.startBudget),
  };
  // Reihenfolge: Code verbrauchen, Dokument, dann Index. Code und Index prüfen dabei noch
  // einmal am frischen Stand, damit gleichzeitige Anfragen nicht beide durchkommen. Bricht es
  // zwischendrin ab, ist höchstens der Code verbraucht und ein unerreichbares Dokument übrig.
  if (invite)
    await updateLeague((l) => {
      if (!findInvite(l, invite.code)) throw new BadRequest(INVALID_INVITE);
      return {
        ...l,
        invites: l.invites.map((i) =>
          i.code === invite.code ? { ...i, usedBy: doc.userId, usedAt: at } : i,
        ),
      };
    });
  await saveManager(doc);
  try {
    await updateEmailIndex((i) => {
      if (i[input.email]) throw new Conflict(EMAIL_TAKEN);
      if (!invite && Object.keys(i).length > 0)
        throw new BadRequest(INVALID_INVITE);
      return { ...i, [input.email]: doc.userId };
    });
  } catch (err) {
    // ApiError: sicher nicht eingetragen, also alles zurück. Bei einem Ausfall ist das offen.
    if (err instanceof ApiError) {
      await deleteManager(doc.userId);
      await updateLeague((l) => ({
        ...l,
        invites: l.invites.map(({ usedBy, usedAt, ...i }) =>
          usedBy === doc.userId ? i : { ...i, usedBy, usedAt },
        ),
      }));
    }
    throw err;
  }
  return doc;
}

/**
 * Anzeige- und Teamnamen ändern. Die Namen werden überall live aus dem Dokument gelesen
 * (Tabelle, Spieltag, Pushes), eine Änderung gilt also sofort, auch rückwirkend.
 * Ohne updatedAt-Sperre wie die Push-Einstellungen: berührt Kader und Aufstellung nicht.
 */
export async function updateProfile(
  userId: string,
  raw: unknown,
  options: Pick<WriteOptions, "session"> = {},
): Promise<ManagerDoc> {
  const input = parse(ProfileInput, raw);
  return updateManager(userId, (doc) => ({ ...doc, ...input }), options);
}

export async function resetPassword(raw: unknown, now: Date): Promise<void> {
  const input = parse(ResetInput, raw);
  if (await isAccountLimited("reset", input.email)) throw new TooManyRequests();
  const userId = (await loadEmailIndex())[input.email];
  const reset = userId
    ? findReset(await loadLeague(), input.code, userId, now)
    : undefined;
  const doc = userId ? await loadManager(userId) : null;
  if (!reset || !doc) throw new BadRequest(INVALID_RESET);

  const at = now.toISOString();
  // Erst hashen, dann frisch laden und schreiben: Das Hashen dauert.
  const passwordHash = await hashPassword(input.password);
  // Erst den Code verbrauchen, am frischen Stand geprüft: Gleichzeitige Anfragen mit
  // demselben Code kommen nicht beide durch.
  await updateLeague((l) => {
    if (!findReset(l, input.code, doc.userId, now))
      throw new BadRequest(INVALID_RESET);
    return {
      ...l,
      // Alle offenen Codes des Kontos, nicht nur der benutzte.
      resets: l.resets.map((r) =>
        r.userId === doc.userId && !r.usedAt ? { ...r, usedAt: at } : r,
      ),
    };
  });
  // Neue Session-Version: Wer mit dem alten Passwort angemeldet ist, fliegt raus. Auch seine
  // Push-Geräte; die eigenen melden sich beim nächsten Besuch der Optionen wieder an.
  // Als Sammeländerung, weil der Code schon verbraucht ist: Sie gibt bei Konflikten (etwa
  // durch eine fremde Session, die dauernd schreibt) nicht so schnell auf.
  await updateManagers(
    [doc.userId],
    ({ push: _removed, ...d }) => ({
      ...d,
      passwordHash,
      sessionVersion: (d.sessionVersion ?? 0) + 1,
    }),
    { stamp: now },
  );
}
