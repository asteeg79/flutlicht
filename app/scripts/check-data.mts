// Build-Schritt vor `next build`: bricht ab, wenn die Spieldaten nicht zum Schema passen.
// Zur Laufzeit prüft lib/game-data.ts nicht mehr. Optionales Argument: anderes Verzeichnis (Test).
import { fileURLToPath } from "node:url";
import { checkData } from "../lib/check-data";

await checkData(
  process.argv[2] ??
    fileURLToPath(new URL("../generated/data", import.meta.url)),
);
console.log("[check-data] Spieldaten geprüft");
