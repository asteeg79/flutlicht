"""Scheduler für den Heim-Rechner (KONZEPT 5.5, 10): wird alle 5 Min. aufgerufen.

Entscheidet rein lokal, welche Jobs fällig sind; nur Jobs erzeugen Abrufe. Die
zufälligen Zeitpunkte werden einmal pro Job gezogen und im Zustand gespeichert,
damit sie bei jedem Aufruf gleich bleiben. Nachts (00–07 Uhr) läuft nichts.
"""

from __future__ import annotations

import json
import logging
import random
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from . import config
from .jobs import match_final, squads
from .jobs.round_events import round_path

log = logging.getLogger(__name__)
BERLIN = ZoneInfo(config.TIMEZONE)

PROVISIONAL_MINUTES = (135, 155)
PROVISIONAL_RETRY = timedelta(minutes=15)
PROVISIONAL_ATTEMPTS = 3
# Fehlt am Finalisierungstag ein Abpfiff, war das Spiel noch nicht: nächster Versuch am Tag darauf.
FINAL_RETRY = timedelta(days=1)
FAILED_ATTEMPTS = 3
TRANSFER_MONTHS = {1, 7, 8}
SQUAD_WEEKDAYS = (0, 3)  # Montag, Donnerstag
# Vorläufige Daten nur bis zur Finalisierung am Folgemorgen; ältere Lücken füllt match-final/backfill.
PROVISIONAL_WINDOW = timedelta(hours=24)
# Das Lebenszeichen nennt die nächsten geplanten Jobs und die zuletzt aufgegebenen.
STATUS_NEXT = 5
GAVE_UP_KEEP = timedelta(days=7)


@dataclass(frozen=True)
class Task:
    key: str
    job: str
    matchday: int | None = None
    event: int | None = None


def _at(day: date, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=BERLIN)


def _random_between(rng: random.Random, start: datetime, end: datetime) -> datetime:
    return start + timedelta(seconds=rng.uniform(0, (end - start).total_seconds()))


def _out_of_night(t: datetime, rng: random.Random) -> datetime:
    """Zeitpunkte zwischen 00 und 07 Uhr auf 07:05–07:35 desselben Morgens schieben."""
    local = t.astimezone(BERLIN)
    start, end = config.NIGHT_HOURS
    if start <= local.hour < end:
        return _random_between(rng, _at(local.date(), end, 5), _at(local.date(), end, 35))
    return t


def _kickoff(f: dict) -> datetime:
    return datetime.fromisoformat(f["kickoffUtc"].replace("Z", "+00:00"))


def _counts(f: dict, grace: timedelta) -> bool:
    """Zählt das Spiel für seinen Spieltag? Höchstens `grace` nach dem ursprünglichen Termin (2.9)."""
    original = datetime.fromisoformat(f["originalKickoffUtc"].replace("Z", "+00:00"))
    return _kickoff(f) - original <= grace


When = Callable[[str, Callable[[], datetime]], datetime]
"""Zeitpunkt einer Aufgabe: beim ersten Mal gezogen und in state["planned"] gemerkt."""


def _round_task(
    now: datetime, by_md: dict[int, list[dict]], raw_dir: Path, done: dict[str, str], when: When, rng: random.Random
) -> list[Task]:
    """round-events: Dienstag 10–14 Uhr vor dem nächsten Spieltag ohne Round-Datei."""
    md = next((md for md in sorted(by_md) if not all(f["status"] == "finished" for f in by_md[md])), None)
    if md is None or round_path(raw_dir, md).exists():
        return []
    first = min(_kickoff(f) for f in by_md[md])
    if first - now > timedelta(days=8):
        return []
    kick_day = first.astimezone(BERLIN).date()
    tuesday = max(kick_day - timedelta(days=(kick_day.weekday() - 1) % 7), now.astimezone(BERLIN).date())
    key = f"round:{md}"
    t = when(key, lambda: _random_between(rng, _at(tuesday, 10), _at(tuesday, 14)))
    # Auch nach dem Anpfiff noch holen: ohne Event-IDs gibt es weder vorläufige noch finale Daten.
    return [Task(key, "round-events", matchday=md)] if key not in done and t <= now else []


def _provisional_tasks(
    now: datetime, fixtures: list[dict], raw_dir: Path, done: dict[str, str], when: When, rng: random.Random
) -> list[Task]:
    """match-provisional: Anpfiff + 135–155 Min., bis zu 3 Versuche im Abstand von 15 Min.,
    nur innerhalb von 24 h nach Anpfiff."""
    tasks: list[Task] = []
    for f in fixtures:
        event = f.get("sofascoreEventId")
        if event is None or f["status"] == "postponed" or f["dataState"] not in ("none", "pending"):
            continue
        key = f"prov:{event}"
        kickoff = _kickoff(f)
        if key in done or match_final.has_final(raw_dir, event) or not now - PROVISIONAL_WINDOW <= kickoff <= now:
            continue
        t = when(key, lambda k=kickoff: k + timedelta(minutes=rng.uniform(*PROVISIONAL_MINUTES)))
        if t <= now:
            tasks.append(Task(key, "match-provisional", matchday=f["matchday"], event=event))
    return tasks


def _open_final(
    by_md: dict[int, list[dict]], state: dict[str, Any], raw_dir: Path, grace: timedelta
) -> tuple[int, list[dict]] | None:
    """Frühester Spieltag, dessen gezählte Spiele beendet sind, dem finale Daten fehlen und
    der noch nicht versucht wurde; mit seinen gezählten Spielen."""
    for md in sorted(by_md):
        games = [f for f in by_md[md] if _counts(f, grace)]
        if not games or not all(f["status"] == "finished" for f in games):
            continue
        finals = [match_final.has_final(raw_dir, f.get("sofascoreEventId")) for f in games]
        if all(finals):
            continue
        key = f"final:{md}"
        # „Erledigt“ ohne eine einzige finale Datei zählt nicht: Bis 12.10.2026 meldete match-final
        # „ok“, ohne etwas abzurufen, wenn die Rundendatei von vor dem Spieltag stammte.
        empty = key not in state.get("gaveUp", {}) and not any(finals)
        if key in state["done"] and not empty:
            continue  # versucht (ggf. aufgegeben); nicht die späteren Spieltage blockieren
        return md, games
    return None


def _final_task(
    now: datetime,
    by_md: dict[int, list[dict]],
    state: dict[str, Any],
    raw_dir: Path,
    when: When,
    rng: random.Random,
    grace: timedelta,
) -> list[Task]:
    """match-final bzw. backfill: höchstens ein Spieltag pro Tag, am Morgen nach dem letzten Spiel 08–10 Uhr."""
    found = _open_final(by_md, state, raw_dir, grace)
    if found is None:
        return []
    md, games = found
    key = f"final:{md}"
    today = now.astimezone(BERLIN).date()
    finals_today = {
        k
        for k, v in state["done"].items()
        if k.startswith("final:") and datetime.fromisoformat(v).astimezone(BERLIN).date() == today
    }
    if finals_today - {key}:
        return []
    last = max(_kickoff(f) for f in games).astimezone(BERLIN).date()
    day = max(last + timedelta(days=1), today)
    t = when(key, lambda: _random_between(rng, _at(day, 8), _at(day, 10)))
    if t > now:
        return []
    job = "match-final" if round_path(raw_dir, md).exists() else "backfill"
    return [Task(key, job, matchday=md)]


def _squads_task(now: datetime, raw_dir: Path, done: dict[str, str], when: When, rng: random.Random) -> list[Task]:
    """squads: montags und donnerstags 10–18 Uhr; im Transferfenster (Jan., Juli, Aug.) alle 2 Tage."""
    today = now.astimezone(BERLIN).date()
    if today.month in TRANSFER_MONTHS:
        day = date.fromordinal(today.toordinal() - today.toordinal() % 2)
    else:
        day = max(today - timedelta(days=(today.weekday() - wd) % 7) for wd in SQUAD_WEEKDAYS)
    key = f"squads:{day.isoformat()}"
    t = when(key, lambda: _random_between(rng, _at(day, 10), _at(day, 18)))
    if key not in done and t <= now and not squads.fetched_since(raw_dir, day):
        return [Task(key, "squads")]
    return []


def _images_task(
    now: datetime, state: dict[str, Any], images_missing: Callable[[], bool], when: When, rng: random.Random
) -> list[Task]:
    """images: fehlende Bilder, höchstens ein Lauf pro Stunde. Die Prüfung liest alle Kader;
    ist nichts offen, gilt das bis zur nächsten Stunde."""
    local_now = now.astimezone(BERLIN)
    key = f"images:{local_now.strftime('%Y-%m-%dT%H')}"
    if key in state["done"] or state.get("imagesComplete") == key:
        return []
    try:
        missing = images_missing()
    except Exception:
        # Bilder sind Beiwerk: Eine unlesbare Kaderdatei darf die übrigen Jobs nicht aufhalten.
        log.exception("Offene Bilder nicht feststellbar, nächster Versuch in einer Stunde")
        missing = False
    if not missing:
        state["imagesComplete"] = key
        return []
    hour = local_now.replace(minute=0, second=0, microsecond=0)
    t = when(key, lambda: _random_between(rng, hour, hour + timedelta(minutes=40)))
    return [Task(key, "images")] if t <= now else []


def plan(
    now: datetime,
    fixtures: list[dict],
    state: dict[str, Any],
    raw_dir: Path,
    images_missing: Callable[[], bool],
    rng: random.Random,
    *,
    grace: timedelta,
) -> list[Task]:
    """Fällige Aufgaben; ergänzt state["planned"] um neu gezogene Zeitpunkte.
    `grace`: Kulanz für verlegte Spiele aus data/season.json (postponedGraceDays)."""
    planned: dict[str, str] = state.setdefault("planned", {})
    done: dict[str, str] = state.setdefault("done", {})
    if config.NIGHT_HOURS[0] <= now.astimezone(BERLIN).hour < config.NIGHT_HOURS[1]:
        return []

    def when(key: str, draw: Callable[[], datetime]) -> datetime:
        if key not in planned:
            planned[key] = _out_of_night(draw(), rng).astimezone(timezone.utc).isoformat()
        return datetime.fromisoformat(planned[key])

    by_md: dict[int, list[dict]] = {}
    for f in fixtures:
        by_md.setdefault(f["matchday"], []).append(f)

    # Reihenfolge fest: Die Zufallszeitpunkte werden in dieser Folge gezogen.
    return [
        *_round_task(now, by_md, raw_dir, done, when, rng),
        *_provisional_tasks(now, fixtures, raw_dir, done, when, rng),
        *_final_task(now, by_md, state, raw_dir, when, rng, grace),
        *_squads_task(now, raw_dir, done, when, rng),
        *_images_task(now, state, images_missing, when, rng),
    ]


def record(state: dict[str, Any], task: Task, now: datetime, outcome: str, error: str | None = None) -> None:
    """Ergebnis eines Jobs vermerken: ok, unfinished (Spiel läuft noch) oder failed."""
    state["lastJob"] = {"key": task.key, "at": now.isoformat(), "outcome": outcome, "error": error}
    attempts: dict[str, int] = state.setdefault("attempts", {})
    if outcome == "ok":
        state["done"][task.key] = now.isoformat()
        attempts.pop(task.key, None)
        return
    n = attempts.get(task.key, 0) + 1
    attempts[task.key] = n
    limit = PROVISIONAL_ATTEMPTS if outcome == "unfinished" else FAILED_ATTEMPTS
    if n >= limit:
        log.warning("%s nach %d Versuchen aufgegeben", task.key, n)
        state["done"][task.key] = now.isoformat()
        state.setdefault("gaveUp", {})[task.key] = now.isoformat()
    else:
        late = outcome == "unfinished" and task.key.startswith("final:")
        retry = FINAL_RETRY if late else PROVISIONAL_RETRY
        state["planned"][task.key] = (now + retry).astimezone(timezone.utc).isoformat()


def status(
    state: dict[str, Any], pause: dict[str, Any], now: datetime, commit: str | None, unpushed: int
) -> dict[str, Any]:
    """Stand für das Lebenszeichen: `/admin` zeigt ihn, der Tick warnt bei Pause und Aufgabe.

    `state` ist der Scheduler-Zustand, `pause` der des Sofascore-Clients (`state.json`:
    Pause und der Abrufweg, der zuletzt ging)."""
    done = state.get("done", {})
    attempts = state.get("attempts", {})
    until = pause.get("pauseUntil")
    upcoming = sorted(
        (datetime.fromisoformat(t), k) for k, t in state.get("planned", {}).items() if k not in done
    )
    return {
        "pause": (
            {"until": until, "reason": pause.get("pauseReason")}
            if until and now < datetime.fromisoformat(until)
            else None
        ),
        "lastJob": state.get("lastJob"),
        "due": [{"key": k, "attempts": attempts.get(k, 0)} for k in state.get("due", []) if k not in done],
        "next": [{"key": k, "at": t.isoformat()} for t, k in upcoming if t > now][:STATUS_NEXT],
        "gaveUp": [
            {"key": k, "at": t}
            for k, t in state.get("gaveUp", {}).items()
            if now - datetime.fromisoformat(t) <= GAVE_UP_KEEP
        ],
        "commit": commit,
        "unpushed": unpushed,
        "route": pause.get("route"),
    }


def load_state(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text()) if path.exists() else {}


def save_state(path: Path, state: dict[str, Any]) -> None:
    """Atomar: erst in eine Nachbardatei, dann umbenennen. Bricht der Rechner mitten im
    Schreiben ab, bleibt der vorige Zustand vollständig erhalten."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(state, f, indent=2, sort_keys=True)
    tmp.replace(path)


# --- Ausführung (vom systemd-Timer bzw. launchd alle 5 Min. aufgerufen) ---

PULL_EVERY = timedelta(minutes=30)
# Lebenszeichen bei jedem dritten Aufruf. Knapp unter 15 Min., damit ein paar Sekunden Versatz
# im Timer nicht auf den vierten verschieben. Die App schlägt nach 45 Min. Stille Alarm.
BEAT_EVERY = timedelta(minutes=14)
STATE_FILE = config.STATE_DIR / "scheduler.json"
LOCK_FILE = config.STATE_DIR / "scheduler.lock"


def _images_missing(raw_dir: Path, img_dir: Path, teams: list[dict]) -> bool:
    from .jobs import images

    return bool(images.todo(raw_dir, img_dir, teams))


def _execute(task: Task, client, raw_dir: Path) -> tuple[str, tuple[str, ...]]:
    """Führt einen Job aus; Rückgabe: Ergebnis und die zu committenden Pfade."""
    from .dispatch import commit_paths, run_job

    _, finished = run_job(task.job, client, raw_dir, task.matchday, task.event)
    return ("ok" if finished else "unfinished"), commit_paths(task.job)


def _elapsed(last: str | None, now: datetime, every: timedelta) -> bool:
    """Ist `every` seit `last` vergangen? Ohne `last` immer."""
    return last is None or now - datetime.fromisoformat(last) >= every


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def run_once(clock: Callable[[], datetime] = _utc_now) -> int:
    """Ein Scheduler-Lauf. Rückgabe: Anzahl ausgeführter Jobs."""
    import fcntl

    from . import gitsync, heartbeat
    from .client import STATE_FILE as PAUSE_FILE
    from .client import FetchError, PauseRequired, default_client
    from .errors import JobError
    from .teams import load_teams

    now = clock()
    config.STATE_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOCK_FILE, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log.info("Scheduler läuft schon, dieser Aufruf endet")
            return 0

        state = load_state(STATE_FILE)

        def beat(at: datetime) -> bool:
            return heartbeat.send(status(state, load_state(PAUSE_FILE), at, *gitsync.head(config.REPO_ROOT)))

        # Nur eine angekommene Meldung zählt, sonst versucht es der nächste Lauf erneut.
        if _elapsed(state.get("lastBeat"), now, BEAT_EVERY) and beat(now):
            state["lastBeat"] = now.isoformat()
        if _elapsed(state.get("lastPull"), now, PULL_EVERY):
            gitsync.pull(config.REPO_ROOT)
            state["lastPull"] = now.isoformat()

        data_dir = config.REPO_ROOT / "data"
        fixtures_path = data_dir / "fixtures.json"
        fixtures = json.loads(fixtures_path.read_text()) if fixtures_path.exists() else []
        season = json.loads((data_dir / "season.json").read_text())
        tasks = plan(
            now,
            fixtures,
            state,
            config.RAW_DIR,
            lambda: _images_missing(config.RAW_DIR, config.IMG_DIR, load_teams(config.TEAMS_FILE)),
            random.Random(),
            grace=timedelta(days=season["postponedGraceDays"]),
        )
        state["due"] = [task.key for task in tasks]
        save_state(STATE_FILE, state)
        if not tasks:
            return 0

        client = default_client()
        ran = 0
        try:
            for task in tasks:
                log.info("Job %s (%s)", task.job, task.key)
                error = None
                try:
                    outcome, paths = _execute(task, client, config.RAW_DIR)
                except PauseRequired as e:
                    log.warning("Abbruch aller Jobs: %s", e)
                    # Der nächste Lauf meldet die Pause sofort (Alarm an die Admins).
                    state.pop("lastBeat", None)
                    save_state(STATE_FILE, state)
                    break
                except (FetchError, JobError) as e:
                    log.warning("%s fehlgeschlagen: %s", task.key, e)
                    outcome, paths, error = "failed", (), str(e)[:300]
                except Exception as e:
                    # Unerwartet (etwa ein geändertes Schema): als Fehlversuch zählen. Sonst bliebe der
                    # Job fällig und riefe bei jedem Aufruf alle 5 Min. erneut ab (KONZEPT 5.6).
                    log.exception("%s fehlgeschlagen", task.key)
                    outcome, paths, error = "failed", (), f"{type(e).__name__}: {e}"[:300]
                record(state, task, clock(), outcome, error)
                save_state(STATE_FILE, state)
                if paths:
                    gitsync.sync(config.REPO_ROOT, task.job, paths)
                # Ein Lauf mit mehreren Jobs dauert länger als der Timer-Abstand.
                beat(clock())
                ran += 1
        finally:
            client.close()
        return ran
