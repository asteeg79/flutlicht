// Anmeldung aus dem Browser. Ruft die beiden NextAuth-Routen selbst auf statt über
// signIn() aus next-auth/react: signIn() wirft bei 429, ohne den Status zu nennen, und
// verlässt bei nicht erreichbarem Server die Seite, trotz `redirect: false`.

const UNAVAILABLE =
  "Die Anmeldung geht gerade nicht. Bitte versuche es gleich noch einmal.";

const TOO_MANY = "Zu viele Versuche. Bitte warte 15 Minuten.";

/**
 * Meldet mit den Feldern `email` und `password` des Formulars an und setzt das
 * Session-Cookie; liefert null oder die Fehlermeldung.
 */
export async function login(form: FormData): Promise<string | null> {
  try {
    const csrf = await fetch("/api/auth/csrf");
    const { csrfToken } = await csrf.json();
    const res = await fetch("/api/auth/callback/credentials", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // NextAuth antwortet dann mit { url } statt mit einer Weiterleitung.
        "X-Auth-Return-Redirect": "1",
      },
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password"),
        csrfToken,
      }),
    });
    if (res.status === 429) return TOO_MANY;
    const { url } = await res.json();
    const params = new URL(url).searchParams;
    const error = params.get("error");
    // Limit je Konto (lib/auth.ts); das Limit je IP antwortet oben mit 429.
    if (params.get("code") === "too-many") return TOO_MANY;
    if (error === "CredentialsSignin")
      return "E-Mail oder Passwort stimmen nicht.";
    return res.ok && !error ? null : UNAVAILABLE;
  } catch {
    // Kein Netz, oder die Antwort ist nicht die von NextAuth (etwa eine Fehlerseite).
    return UNAVAILABLE;
  }
}
