import type { ManagerDoc } from "@fm/core";
import { auth } from "@/lib/auth";
import { loadManager } from "@/lib/storage";

/**
 * Manager-Dokument zur Session, für API (withUser) und Seiten (currentManager). Das JWT
 * allein reicht nicht, es gilt 30 Tage: null auch, wenn das Konto gelöscht ist oder ein
 * Passwort-Reset die Session beendet hat. Tokens und Dokumente von vor dieser Prüfung
 * tragen keine Version, das zählt als 0.
 */
export async function sessionManager(): Promise<ManagerDoc | null> {
  const user = (await auth())?.user;
  const doc = user?.id ? await loadManager(user.id) : null;
  if (!doc) return null;
  return (doc.sessionVersion ?? 0) === (user?.sessionVersion ?? 0) ? doc : null;
}
