# Security-Agent: Plan

Stand 31.12.2026. Der Pilot läuft in Flutlicht. Ab Phase 4 läuft der Tagesabgleich zentral
in SecCo, PR-Prüfung und Wochenscan kommen als gemeinsame Workflows aus
`asteeg79/security-workflows`. Einzelentscheidungen stehen in `docs/entscheidungen.md`.

Repos: flutlicht, scvh-app, rechnungs-agent, physionews (öffentlich), myworkgrid,
nachspielzeit, portfolio-analyser, vinted-relist (öffentlich), wm-tipp-agent.

## Phasen

| Phase | Inhalt | Stand |
| --- | --- | --- |
| 0 | PHP2Shell-Check, `security/inventory.yml` je Repo | erledigt (alle neun) |
| 1 | Renovate für Actions, Images und Laufzeiten; Dependabot-Security-Updates für Pakete; kritische und hohe Lücken schließen | erledigt. Node und Python werden nur nach Freigabe im Dashboard zum PR |
| 2 | Pilot Flutlicht: PR-Prüfung (gitleaks, Semgrep, Claude-Review), Wochenscan (Semgrep, gitleaks, ZAP) | Gate A am 18.11. ausgewertet: weiter mit Phase 4. Nachschärfungen am 30.12. umgesetzt, offen ist der Branch-Schutz (`security/gate-a.md`, Umsetzung) |
| 3 | Pilot Flutlicht: Tagesabgleich (OSV, CISA KEV, endoflife.date), Fristen 24 h / 7 / 30 / 90 Tage, Alarm per Erwähnung | läuft seit 03.11. |
| 3b | Security-Cockpit (siehe unten) | Web-App SecCo auf https://security.a-tec.dev: Schritt 1 (Ansicht) und 2 (Aktionen) laufen seit 04.11.; Issue-Cockpit #28 abgeschaltet |
| 4 | Rollout auf alle Repos, zentral über SecCo und `security-workflows` | Plan am 30.12. beschlossen; A bis E am 31.12. gemergt, A läuft bis 08.01. parallel. Gate B um den 28.01.2027 |

## Gate A (04.11. bis 18.11.2026)

- Jeden Fund aus PR-Prüfung, Wochenscan und Tagesabgleich als treffend oder als Fehlalarm einordnen.
- Fehlalarme kommen als bekannte Ausnahmen in `security/review-instructions.md`.
- Kosten messen: Actions-Minuten und Claude-Token je PR.
- Weiter, wenn es wenige Fehlalarme gibt, kein echter Fund durchrutscht und die Kosten im Rahmen bleiben.

## Security-Cockpit

Eine Stelle, an der der Stand aller Scans steht und an der Updates und Fixes entschieden
werden. Seit 04.11.2026 die Web-App **SecCo** (Repo `asteeg79/SecCo`, Next.js auf Vercel,
https://security.a-tec.dev). Das Issue-Cockpit (#28, `security-cockpit.yml`) war Alex zu
wenig sprechend (Entscheidung vom 04.11.) und ist seit Schritt 2 abgeschaltet.

**Schritt 1 (fertig): nur lesen**

- Daten direkt von der GitHub-API über die GitHub-App „SecCo lesen“, nur Leserechte, für alle
  neun Repos installiert. Kein Pi, keine Datenbank, keine Actions-Minuten.
- Übersicht: „Braucht deine Entscheidung“, Zahlen je Schwere, die neun Repos mit Ampel,
  was gerade läuft, geplante Prüfungen mit Verspätung (drei Stunden nach Fälligkeit).
- Funde: Dependabot-Meldungen aller Repos mit Frist (24 h / 7 / 30 / 90 Tage), Status (offen,
  Fix-PR, akzeptiert laut `security/accepted-risks.json`) und Ort (Betrieb oder Entwicklung).
- Updates: PRs von Renovate und Dependabot mit CI und betroffenen Dateien, Freigaben aus dem
  Dependency Dashboard.
- Login per GitHub, nur die feste ID des Besitzers.

**Schritt 2 (fertig): Aktionen**

- Mergen, Renovate-Update freigeben, Risiko um 90 Tage verlängern (PR auf
  `security/accepted-risks.json`), Tagesabgleich oder Wochenscan starten; je mit
  Bestätigung, Fortschritt und Protokoll.
- Die Web-App startet nur `aktion.yml` in SecCo (Token nur dafür). Der Workflow läuft nur für
  den Besitzer, prüft gegen den aktuellen Stand bei GitHub (PR offen, CI grün, mergebar, Autor
  Renovate, Dependabot oder ein `claude/*`-Branch, Head-SHA wie angezeigt) und schreibt mit
  der App „SecCo handeln“, deren Token nur für das Ziel-Repo gilt. Erster Lauf am 04.11. grün.

**Nächste Schritte**

3. Push aufs Handy (neuer kritischer oder hoher Fund, Frist in 24 h, Scan überfällig) und
   optional Erklärungen je Fund per Claude. Webhooks für „Was gerade passiert“ ohne Neuladen.

**Grenzen:** SecCo schreibt nie direkt auf `main`, außer beim Mergen eines geprüften PRs. Es
löscht nichts und ändert keine Einstellungen. Texte aus PRs und Advisories gelten als Daten
und werden nie ausgeführt.

## Phase 4: Rollout

Beschlossen am 30.12.2026, am 31.12. in zwei Punkten geändert (`docs/entscheidungen.md`):
Workflows aus dem privaten SecCo dürfen öffentliche Repos nicht aufrufen, deshalb liegen die
gemeinsamen Workflows im öffentlichen Repo `asteeg79/security-workflows`. Der Wochenscan läuft
je Repo, weil die Vercel-Schlüssel für ZAP dort liegen und ein zentraler Lauf kaum Minuten
spart.

**Zentral in SecCo (ein Lauf für alle Repos):**

- **Tagesabgleich** (`tagesabgleich.yml`): Lockfiles, Inventar und Risiken aller Repos über die
  API, dann OSV, CISA KEV und endoflife.date. Ein Fristen-Issue je Repo in SecCo, Erwähnung des
  Besitzers bei neuen kritischen oder hohen Funden und bei abgelaufenen Fristen.
**Je Repo, als Reusable Workflow aus `security-workflows` auf einen Commit gepinnt:**

- **PR-Prüfung** (`pr-pruefung.yml`): gitleaks, Semgrep, Claude-Review.
- **Wochenscan** (`wochenscan.yml`): Semgrep über das Repo, gitleaks über die Historie, ZAP
  gegen die Live-URL (flutlicht, scvh-app, myworkgrid, physionews). Die anderen fünf bekommen
  kein ZAP: portfolio-analyser liegt hinter Cloudflare Access, das Cockpit von nachspielzeit
  hinter der Anmeldung, wm-tipp-agent ist nicht gehostet, rechnungs-agent und vinted-relist
  haben keine Web-App. Bericht als Issue im Repo.

Dazu je Repo `security/review-instructions.md`, `security/accepted-risks.json` und, wo nötig,
`.zap/rules.tsv`.

**Schritte** (je ein PR, gemergt nur nach „merge“):

| Schritt | Inhalt | Fertig, wenn |
| --- | --- | --- |
| A | Zentraler Tagesabgleich in SecCo. Eine Woche parallel zu `security-daily.yml` hier, danach wird der hier abgeschaltet | Eine Woche dieselben Funde wie hier; Fristen für alle Repos |
| B | PR-Prüfung als Reusable Workflow; flutlicht, scvh-app und myworkgrid steigen von ihren Kopien um | Erledigt 31.12.: Probe-PR in den drei grün, Kopien gelöscht |
| C | Wochenscan als Reusable Workflow; flutlicht, scvh-app und myworkgrid steigen von ihren Kopien um | Erledigt 31.12.: Probelauf im PR der drei grün, Ausnahmen aus Gate A übernommen |
| D | Welle 1, Rest: physionews | Erledigt 31.12.: Probe-PR grün (physionews#27) |
| E | Welle 2: nachspielzeit, portfolio-analyser, rechnungs-agent, wm-tipp-agent, vinted-relist; Inventare von nachspielzeit (EliteDesk statt Pi) und rechnungs-agent (Python-Version) korrigieren | Erledigt 31.12.: Probe-PR je Repo grün. Offen: Python-Version von rechnungs-agent auf dem Mac |
| Gate B | etwa 4 Wochen nach E | Zeit bis zum Fix je Schwere, eingehaltene Fristen |

**Vom Besitzer:**

- Vor B: In SecCo unter Settings → Actions → General → Access „Accessible from repositories
  owned by the user“ wählen. Erledigt am 31.12., wird durch `security-workflows` nicht mehr
  gebraucht.
- `ANTHROPIC_API_KEY` als Secret in physionews, nachspielzeit, portfolio-analyser,
  rechnungs-agent, wm-tipp-agent und vinted-relist setzen; bis dahin laufen dort nur gitleaks
  und Semgrep. Persönliche Konten haben keine kontoweiten Secrets.
- wm-tipp-agent: Den API-Football-Schlüssel widerrufen, der seit 30.05.2026 in der Git-Historie
  steht (Wochenscan-Probe am 31.12.).
- Branch-Schutz für `main`: Sonst gehen direkte Pushes an der PR-Prüfung vorbei (Gate A).
- kegelgoetter: Gehört es dazu? Es ist nach dem Plan entstanden; SecCo zeigt es schon an.

## Betrieb

| Rhythmus | Was |
| --- | --- |
| je PR | Secret-Scan, Semgrep, Claude-Review |
| täglich | Tagesabgleich mit Fristen und Alarm |
| montags | Wochenscan und Bericht, Renovate-PRs |
| bei Ablauf des Prüfdatums | akzeptiertes Risiko zählt wieder als offen |
| vierteljährlich | Werkzeugversionen heben (OSV-Scanner, gitleaks, Semgrep) |
| nach dem Rollout (Gate B) | Zeit bis zum Fix je Schwere, eingehaltene Fristen |

**Actions-Kontingent:** Es war schon einmal aufgebraucht. Für die sieben privaten Repos überschlagen:

- Tagesabgleich etwa 60 Minuten im Monat (zentral in SecCo statt etwa 210 in sieben Repos)
- Wochenscan etwa 70 Minuten im Monat in den sechs privaten Repos (gemessen: 4 Minuten je Lauf mit ZAP, ohne ZAP weniger)
- SecCo: nur einzelne Läufe von `aktion.yml` je Aktion (Ansicht ohne Actions-Minuten)
- dazu die PR-Prüfungen

Das ist neben der bestehenden CI ein Teil der 2.000 Freiminuten; öffentliche Repos zählen nicht. Die Cron-Zeiten werden gestaffelt, es gibt kein ZAP ohne Live-URL und die PR-Prüfung nur bei Codeänderungen.

## Offene Entscheidungen

- Beobachten: `middleware.ts` → `proxy.ts` in Flutlicht, sobald Next.js Anweisungen für die Edge-Runtime veröffentlicht oder `middleware.ts` entfernt (Entscheidung vom 04.11.).

- Auto-Merge für Patch-Updates. Vorschlag: nein. Das Cockpit macht das Mergen zu einem Klick.
- Alarmkanal. Vorschlag: die Erwähnung bei GitHub, also Mail und Push nach den GitHub-Einstellungen.
- CSP mit Nonces in Flutlicht. Sie kostet die statische Startseite.
