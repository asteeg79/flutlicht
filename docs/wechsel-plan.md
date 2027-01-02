# Auswechseln: neuer Ablauf und Umsetzungsplan

Stand 02.01.2027, mit Alex abgestimmt. **Umgesetzt am 02.01.2027**
(Schritte 1–6, noch nicht live). Ziel: live vor der ersten
Sperre von Spieltag 15 (Fr., 08.01.2027, 19:00 Uhr Berlin).

## 1 · Der neue Ablauf

**Vor der Sperre: Ausfälle sehen**

- Verletzte, gesperrte und fragliche Spieler sind auf Spielfeld, Bank und im Auswahl-Sheet markiert.
- „Gesperrt“ heißt hier: Karten-Sperre. Die 90-Minuten-Sperre heißt in der Oberfläche
  weiter „fixiert“ und behält ihr Schloss.
- Ändert ein Tausch von Hand die Formation, sagt ein Toast das („Du spielst jetzt 3-5-2.“).
- Die Erinnerung (24 h / 3 h) kommt auch, wenn ein Starter verletzt oder gesperrt ist.

**Während des Spieltags: automatisch nachrücken**

1. Ein Starter fällt erst aus, wenn sein Spiel **entschieden** ist und er 0 Minuten hat.
   Entschieden heißt: Das Spiel hat Daten, oder es zählt nicht (2.9), oder der Verein spielt nicht.
   Bis dahin ist sein Platz „offen“ und niemand rückt nach.
2. **Schritt 1, gleiche Position** (wie bisher): B1→B3, Torwart nur durch Ersatztorwart.
   Entschieden wird, sobald alle davorstehenden Starter derselben Position und alle
   davorstehenden Bankspieler derselben Position entschieden sind.
3. **Schritt 2, andere Position** (neu): erst, wenn **alle** Starter und Bankspieler
   entschieden sind. B1→B3: Wer gespielt hat und noch frei ist, übernimmt den ersten leeren
   Platz eines Feldspielers, bei dem die Formation erlaubt bleibt (`FORMATIONS`). Danach
   wieder ab B1, bis niemand mehr passt.
4. Der Manager bekommt je Wechsel eine Nachricht, bei geänderter Formation mit Hinweis darauf.

Durch das Warten in 2 und 3 wird ein gemeldeter Wechsel nicht wieder zurückgenommen, außer
die Spieldaten selbst ändern sich. Bei den 90 Spielen mit vorläufigen und finalen Daten kam
das nie vor (gespielt ja/nein).

**Unverändert:** 90-Minuten-Sperre, kein Startelf-Bonus für Nachrücker, kein Vizekapitän,
Kapitänsbonus verfällt bei 0 Minuten.

**Stichtag:** Schritt 2 gilt ab Spieltag 15 (`RULES.crossPositionSubsFrom`). Die Tabelle wird
bei jedem Aufruf neu gerechnet; ohne Stichtag änderten sich alte Ergebnisse, die Prämien
dazu sind aber schon gutgeschrieben. Das Warten braucht keinen Stichtag, es wirkt nur auf
laufende Spieltage.

## 2 · Woher die Markierung kommt

Keine neuen Abrufe (5.6): `missingPlayers` steht schon in den gespeicherten Aufstellungen,
Karten stehen in den Punkten. Maßgeblich ist das letzte Spiel des Vereins, der Blick geht
auf dessen nächstes Spiel. Gemessen an den Spieltagen 1–14:

| Markierung | Bedingung | Fälle | danach 0 Min. |
|---|---|---|---|
| **gesperrt** | Rot, Gelb-Rot oder 5./10./15. Gelbe im letzten Spiel; oder gemeldete Sperre, die über das nächste Spiel hinausgeht | 24 | 100 % |
| **verletzt** | `missing`, erwartetes Ende nach dem nächsten Spiel | 584 | 92 % |
| **fraglich** | `missing` mit Ende vor dem nächsten Spiel, oder `doubtful` | 218 | 71 % |
| keine | abgelaufene Karten-Sperre | 23 | 48 % |

„verletzt“ umfasst auch Krankheit und andere gemeldete Ausfälle. Die Diagnose wird nicht
nach `data/` übernommen.

**Grenze:** Die Markierung ist zuverlässig, aber nicht vollständig. Von 168 Ausfällen von
Stammspielern (Ø ≥ 60 Min. in den drei Spielen davor) waren nur 28 (17 %) vorher gemeldet
oder nach Rot bzw. Gelb-Rot absehbar. Der Rest ist Rotation oder passiert unter der Woche.
Die Nachrück-Regel bleibt deshalb der wichtigere Teil.

## 3 · Schritte

Je Schritt ein Commit, vorher `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check`.

| # | Inhalt | Dateien | Prüfen |
|---|---|---|---|
| 1 | **Regeln.** `MatchdayPoints.open` (IDs der Spieler, deren gewertetes Spiel noch keine Daten hat; fehlt = leer). `scoreManager` nach Abschnitt 1, `SlotScore.pending`, gewertete Formation im Ergebnis, Stichtag | `core/src/points.ts`, `standings.ts`, `config/rules.ts`, `schemas/data.ts` | Zuerst Tests, die heute rot sind: Bank spielt Freitag, Starter Sonntag → kein Wechsel. Zwei ABW aus, ein MF auf der Bank → Formationswechsel. Ungültige Formation → 0 Punkte. Spieltag 14 rechnet wie bisher. Alle Beispiele aus 3.5 bleiben grün |
| 2 | **Daten.** Pipeline schreibt `open` je Spieltag und `availability` (`injured`, `suspended`, `doubtful`) je Spieler; die Regel dafür liegt in `core` | `core/src/availability.ts`, `pipeline/src/raw.ts`, `steps/points.ts`, `build.ts` | Fixture-Tests je Zeile der Tabelle oben. Neu gerechnete Spieltage 1–14: Punkte unverändert |
| 3 | **Spieltag-Seite.** Status folgt dem Starter, solange der Platz offen ist. Texte „offen“, „kein Einsatz, Bank noch offen“, „eingewechselt für …“; Hinweis bei geänderter Formation | `app/app/(app)/spieltag/[n]/page.tsx`, `app/lib/standings.ts` | Test mit laufendem Spieltag: Live-Punkte, Rang und „Noch offen“ stimmen |
| 4 | **Nachrichten.** Eigener Push-Typ „Wechsel“, abschaltbar, bei bestehenden Konten an. Ein Push je Wechsel, nur für den aktuellen gewerteten Spieltag ab 15 | `core/src/tick.ts`, `schemas/manager.ts`, `app/components/push-settings.tsx` | Zweiter Tick sendet nichts. Offener Platz sendet nichts. Alte Dokumente ohne das Feld laden |
| 5 | **Markierung.** Zeichen mit Text und Farbe auf Spielfeld und Bank, Klartext im Auswahl-Sheet samt Stand („nach Spieltag 14“), im `aria-label` enthalten. Toast bei Formationswechsel von Hand. Auto-Aufstellung behandelt „verletzt“ und „gesperrt“ wie „kein Spiel“, „fraglich“ nicht. Erinnerung erweitert | `team-lineup.tsx`, `arena/pitch.tsx`, `team/page.tsx`, `core/src/tick.ts` | E2E auf iPhone (WebKit) und Android, Screenshots ansehen, hell und dunkel |
| 6 | **Texte.** `KONZEPT.md` 2.3, 2.5, 7.1, 9; Anleitung (B1 stimmt dann wirklich); `entscheidungen.md`, `fortschritt.md` | `docs/`, `guide-content.tsx` | `guide.test.ts` grün |

Schlüssel in `system-state`: `sub:{N}:{userId}:{starter}:{nachrücker}`.

Push-Texte:

- „🔁 Ryerson rückt für Schlotterbeck nach.“
- „🔁 Stiller rückt für Schlotterbeck nach. Deine Elf zählt jetzt als 3-5-2 statt 4-4-2.“

## 4 · Ausrollen

- Schritte 1–3 gehören zusammen und müssen vor dem 08.01., 19:00 Uhr live sein. Werden sie
  nicht fertig, rückt der Stichtag auf den nächsten Spieltag, der noch nicht begonnen hat.
- Schritte 4 und 5 können einzeln folgen.
- Neue Felder in `data/` sind optional: App und Daten dürfen nacheinander aktualisiert werden.
- Nach dem Merge „Compute“ von Hand starten: Eine reine Codeänderung löst den Workflow nicht
  aus, `open` und `availability` fehlten sonst bis zum nächsten Abruf.
- Den Mitspielern die neue Regel vor Spieltag 15 ankündigen.
