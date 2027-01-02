"""Job match-final: lineups + incidents aller beendeten Spiele eines Spieltags (2 × 9 Abrufe).

Liest die Event-IDs aus der Datei von round-events. Mit `event_id` nur dieses Spiel.
Beendet ist ein Spiel laut Rundendatei oder laut `data/fixtures.json`: Die Rundendatei
stammt meist vom Dienstag vor dem Spieltag und nennt dann alle Spiele `notstarted`.
Spiele, deren Final-Dateien schon vorliegen, werden übersprungen: Der Job ist nach
einem Abbruch wiederaufnehmbar und der Backfill ruft nichts doppelt ab.

Als final gilt ein Spiel nur mit dem Abpfiff in den Incidents von Sofascore. Fehlt er, war die
Angabe in der Rundendatei oder in fixtures.json falsch: Es wird nichts gespeichert, und der
Scheduler versucht es am nächsten Tag noch einmal.
"""

import json
import logging
from pathlib import Path

from .. import config
from ..client import Client, FetchError
from ..errors import JobError
from ..raw import read_raw, write_raw
from .match_provisional import full_time
from .round_events import round_path

log = logging.getLogger(__name__)

PHASE = "final"


def _final_dir(raw_dir: Path, event_id: int) -> Path:
    # int(): Die Event-ID kommt aus der Rundendatei und landet im Pfad.
    return raw_dir / "sofascore" / "matches" / str(int(event_id)) / PHASE


def has_final(raw_dir: Path, event_id: int | None) -> bool:
    """Liegen die finalen Daten des Spiels schon vor? Ohne Event-ID nie."""
    return event_id is not None and (_final_dir(raw_dir, event_id) / "incidents.json").exists()


def _finished_in_fixtures(raw_dir: Path, matchday: int) -> set[int]:
    path = raw_dir.parent / "data" / "fixtures.json"
    if not path.exists():
        return set()
    return {
        f["sofascoreEventId"]
        for f in json.loads(path.read_text(encoding="utf-8"))
        if f["matchday"] == matchday and f["status"] == "finished"
    }


def run(client: Client, raw_dir: Path, matchday: int, event_id: int | None = None) -> tuple[list[Path], bool]:
    """Rückgabe: geschriebene Dateien und ob alle Spiele abgepfiffen waren."""
    rpath = round_path(raw_dir, matchday)
    if not rpath.exists():
        raise JobError(f"{rpath} fehlt, zuerst round-events für Spieltag {matchday} ausführen")
    finished = _finished_in_fixtures(raw_dir, matchday)
    events = [
        e
        for e in read_raw(rpath)["events"]
        if (e["status"]["type"] == "finished" or e["id"] in finished) and event_id in (None, e["id"])
    ]
    if event_id is not None and not events:
        raise JobError(f"Event {event_id} ist an Spieltag {matchday} nicht beendet oder unbekannt")
    if not events:
        raise JobError(f"Spieltag {matchday}: kein beendetes Spiel in {rpath.name} und data/fixtures.json")
    written: list[Path] = []
    complete = True
    for event in events:
        if has_final(raw_dir, event["id"]):
            continue
        match_dir = _final_dir(raw_dir, event["id"])
        url = f"{config.API}/event/{int(event['id'])}"
        try:
            incidents = client.get_json(f"{url}/incidents")
        except FetchError as e:
            # Vor dem Anpfiff kennt Sofascore keine Incidents.
            if e.status != 404:
                raise
            incidents = {}
        if not full_time(incidents):
            log.warning("Event %d: kein Abpfiff bei Sofascore, nicht als final gespeichert", int(event["id"]))
            complete = False
            continue
        # incidents zuletzt schreiben: has_final liest daran ab, dass beide Dateien da sind.
        for kind, data in (("lineups", client.get_json(f"{url}/lineups")), ("incidents", incidents)):
            path = match_dir / f"{kind}.json"
            write_raw(path, f"{url}/{kind}", PHASE, data)
            written.append(path)
    return written, complete
