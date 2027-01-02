// Vor dem Abmelden: Was dieser Browser über das Konto weiß, gehört nicht dem nächsten, der
// sich hier anmeldet. Die Einstellung Hell/Dunkel bleibt, sie gehört zum Gerät.
import { SNAPSHOT_PREFIX } from "@/components/arena/live-diff";
import { PUSH_OWNER_KEY } from "@/hooks/usePush";

/** Cache-Namen des Service Workers (public/sw.js). */
const CACHE_PREFIX = "fm-";
const TIMEOUT_MS = 3000;

/** Gerät beim Dienst und beim Server abmelden; der Server braucht dafür noch die Session. */
async function removePush(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;
  await Promise.all([
    sub.unsubscribe(),
    fetch("/api/push/subscribe", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }),
  ]);
}

function removeStored(): void {
  for (const key of Object.keys(localStorage))
    if (key.startsWith(SNAPSHOT_PREFIX) || key === PUSH_OWNER_KEY)
      localStorage.removeItem(key);
}

/** Gespeicherte Seiten für den Offline-Fall. */
async function removePages(): Promise<void> {
  if (!("caches" in globalThis)) return;
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((n) => n.startsWith(CACHE_PREFIX))
      .map((n) => caches.delete(n)),
  );
}

/** Räumt auf, so weit es geht; ein Fehler hält das Abmelden nicht auf. */
export async function cleanUpDevice(): Promise<void> {
  const steps = [removePush, async () => removeStored(), removePages];
  await Promise.allSettled(steps.map((step) => step()));
}
