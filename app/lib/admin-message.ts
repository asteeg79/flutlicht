// Grenzen der „Nachricht an alle“, für Formular und Server. Kurz, weil Handys auf dem
// Sperrbildschirm nur wenige Zeilen zeigen.
export const MESSAGE_TITLE_MAX = 50;
export const MESSAGE_BODY_MAX = 180;

export interface MessageReport {
  /** Anzeigenamen der Manager, bei denen mindestens ein Gerät erreicht wurde. */
  reached: string[];
  /** Ohne Push, abgelaufen oder Versand fehlgeschlagen. */
  missed: string[];
}
