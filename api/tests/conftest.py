"""Extrait réel de six stations, lu directement ou servi par un faux Hub'Eau. Horloge : 31 décembre 2026, midi à Paris."""
import gzip
import json
import threading
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
from fastapi.testclient import TestClient

from app import features, importer
from app.main import app

NOW = datetime(2026, 12, 31, 11, 0, tzinfo=UTC)
REFERENCE = json.loads(Path(__file__).with_name("reference").joinpath("attendus.json").read_text())
SAMPLE = Path(importer.__file__).parent / "sample/QmnJ"
API = "/api/v1"
DOUBS, SAONE, BOURBRE, RHONE = "U251201001", "U430001001", "V177401001", "V720001001"
OYAPOCK, LAY = "6020000101", "N300161010"


def sample(code: str) -> list[dict]:
    return [row for file in sorted(SAMPLE.glob(f"{code}-*")) for row in json.loads(gzip.decompress(file.read_bytes()))]


class Producer:
    """Même contrat que Hub'Eau : pages, curseur en http://, total annoncé, filtre sur la date de production."""

    def __init__(self, *codes: str):
        self.original = {code: sample(code) for code in codes}
        self.reset()
        producer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                query = {key: value[0] for key, value in parse_qs(urlsplit(self.path).query).items()}
                producer.requests.append(query)
                status = producer.failures.get(len(producer.requests), producer.failures.get("all", 200))
                body = json.dumps(producer.answer(query)).encode() if status == 200 else b"{}"
                if status == "cut":
                    body = json.dumps(producer.answer(query)).encode()[:100]
                self.send_response(206 if status in (200, "cut") else status)
                self.send_header("Content-Length", str(len(body) + 1000 * (status == "cut")))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/hydrometrie"
        threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def reset(self) -> None:
        self.rows = {code: [row | {"date_prod": "2026-12-01T00:00:00Z"} for row in rows] for code, rows in self.original.items()}
        self.requests, self.failures, self.edit = [], {}, lambda answer: answer

    def answer(self, query: dict) -> dict:
        found = [row for row in self.rows.get(query["code_entite"], ())
                 if query["date_debut_obs_elab"] <= row["date_obs_elab"] <= query["date_fin_obs_elab"]
                 and row["date_prod"][:10] >= query.get("date_debut_prod", "")]
        start, size = int(query.get("cursor", 0)), int(query["size"])
        following = None
        if start + size < len(found):
            following = "http://ailleurs.example/hydrometrie/obs_elab?" + urlencode(query | {"cursor": start + size})
        return self.edit({"count": len(found), "next": following, "data": found[start:start + size]})

    def full_reads(self) -> int:
        return sum(query["size"] != "1" for query in self.requests)


def settings(monkeypatch, producer: Producer) -> None:
    """Panel réduit aux stations du faux producteur, sans attente entre les appels."""
    monkeypatch.setattr(importer, "PANEL", [station for station in importer.PANEL if station["code_station"] in producer.original])
    monkeypatch.setenv("SOURCE_URL", producer.url)
    monkeypatch.setattr(importer, "MIN_VALUES", 20_000)
    monkeypatch.setattr(importer, "PAUSE", 0)
    monkeypatch.setattr(importer, "RETRY_AFTER", (0, 0))


@pytest.fixture(scope="session")
def lay():
    """Le Lay seul : des trous et 43 débits nuls."""
    producer = Producer(LAY)
    yield producer
    producer.server.shutdown()
    producer.server.server_close()


@pytest.fixture
def producer(lay, monkeypatch):
    lay.reset()
    settings(monkeypatch, lay)
    return lay


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(features, "now", lambda: NOW)
    return tmp_path


@pytest.fixture(scope="session")
def imported(tmp_path_factory):
    """Un seul import de l'extrait pour tous les tests de lecture."""
    folder = tmp_path_factory.mktemp("data")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("SOURCE_URL", "sample")
        importer.publish(folder, NOW)
    return folder


@pytest.fixture
def client(imported, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(imported))
    monkeypatch.setattr(features, "now", lambda: NOW)
    return TestClient(app)


@pytest.fixture
def get(client):
    def read(path: str, status: int = 200, **params):
        answer = client.get(API + path, params=params)
        assert answer.status_code == status, answer.text
        return answer.json()
    return read


@pytest.fixture
def day(get):
    def read(code: str, date: str, ref: str = "1991-2020") -> dict:
        days = get(f"/stations/{code}/years/{date[:4]}", ref=ref)["days"]
        return next(day for day in days if day["date"] == date)
    return read
