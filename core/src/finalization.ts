// Finalisierung (KONZEPT 9): Zwischen den finalen Punkten (Deploy) und dem Tick, der die
// Aufstellungen einfriert, liegen einige Minuten. Was in dieser Zeit gilt, steht hier.
import type { ManagerDoc } from "./schemas/manager";

/** Schlüssel in system-state, unter dem der Tick eine verbuchte Finalisierung vermerkt. */
export const finalizationKey = (matchday: number) => `final:${matchday}`;

/** Finale Spieltage, die der Tick noch nicht verbucht hat (Aufstellung einfrieren, 9), aufsteigend. */
export function unfinalizedMatchdays(
  finals: ReadonlyMap<number, unknown>,
  done: ReadonlySet<string>,
): number[] {
  return [...finals.keys()]
    .filter((md) => !done.has(finalizationKey(md)))
    .sort((a, b) => a - b);
}

/**
 * Wartet die Aufstellung des Managers noch darauf, für einen finalen Spieltag eingefroren
 * zu werden? Die Punkte sind dann schon bekannt, die Sperren aber gelten schon für den
 * nächsten Spieltag: Bis zum Tick darf sich an der Aufstellung nichts ändern.
 */
export function finalizationPending(
  manager: Pick<ManagerDoc, "firstMatchday">,
  unfinalized: readonly number[],
): boolean {
  return unfinalized.some((md) => md >= manager.firstMatchday);
}
