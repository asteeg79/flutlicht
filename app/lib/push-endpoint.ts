// Was als Push-Gerät gilt. Der Server ruft den endpoint später selbst auf, und er kommt vom
// Client: Erlaubt sind nur die Push-Dienste der Browser, sonst ließe sich der Server zu
// beliebigen Adressen schicken. Eigenes Schema statt PushSubscriptionJson aus core: Das liest
// auch gespeicherte Dokumente, und ein altes Gerät darf kein Konto unlesbar machen.
import { z } from "zod";

const PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome und verwandte (Edge auf Android, Samsung, Opera, Brave)
  "jmt17.google.com", // Staging-Adresse von FCM im Chromium-Quelltext
  "push.services.mozilla.com", // Firefox
  "push.apple.com", // Safari
  "notify.windows.com", // Edge auf Windows
];

export function isPushEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, port, hostname, username, password } = new URL(endpoint);
  return (
    // web-push liest die Adresse mit url.parse, und das beendet den Host schon bei ; ' { } und
    // anderen Zeichen, die URL darin erlaubt: Der Server riefe sonst einen fremden Host auf.
    /^[a-z0-9.-]+$/.test(hostname) &&
    username === "" &&
    password === "" &&
    protocol === "https:" &&
    port === "" &&
    PUSH_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`))
  );
}

/** Längen großzügig über dem, was Browser liefern (Schlüssel: 87 und 22 Zeichen). */
export const PushDeviceInput = z.object({
  endpoint: z.string().max(2048).refine(isPushEndpoint),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(200) }),
});
