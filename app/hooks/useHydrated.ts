"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * false im ausgelieferten HTML, true, sobald React die Seite übernommen hat. Formulare mit
 * Passwort sperren bis dahin ihren Knopf: Vorher greift onSubmit nicht, und der Browser
 * schickt das Formular selbst ab.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
