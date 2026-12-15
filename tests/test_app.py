import io
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import create_app  # noqa: E402

CSV = (
    "category,question,hint1,hint2,hint2_image,hint3,answer\n"
    "Science,What is H2O?,Liquid,,drop.png,You drink it,Water\n"
    "History,Who built pyramids?,Ancient,Egypt,,Desert,Egyptians\n"
)


@pytest.fixture
def client(tmp_path):
    app = create_app(db_path=str(tmp_path / "t.db"), upload_dir=str(tmp_path / "up"))
    return app.test_client()


def upload(client, text):
    return client.post("/api/import", data={"file": (io.BytesIO(text.encode()), "c.csv")},
                       content_type="multipart/form-data")


def test_import_and_draw_marks_seen(client):
    r = upload(client, CSV)
    assert r.status_code == 200, r.json
    assert r.json["created"] == 2

    cards = client.get("/api/cards").json["cards"]
    water = next(c for c in cards if c["answer"] == "Water")
    assert water["hints"][1] == {"text": "", "image": "/media/drop.png"}

    drawn = set()
    for _ in range(2):
        res = client.post("/api/game/next", json={}).json
        drawn.add(res["card"]["id"])
    assert len(drawn) == 2  # never repeats
    assert client.post("/api/game/next", json={}).json["card"] is None

    cats = client.get("/api/categories").json
    assert all(c["remaining"] == 0 and c["total"] == 1 for c in cats)


def test_category_filter_and_unsee(client):
    upload(client, CSV)
    sci = next(c for c in client.get("/api/categories").json if c["name"] == "Science")
    res = client.post("/api/game/next", json={"category_ids": [sci["id"]]}).json
    assert res["card"]["category"] == "Science" and res["remaining"] == 0
    assert client.post("/api/game/next", json={"category_ids": [sci["id"]]}).json["card"] is None

    assert client.post("/api/admin/unsee", json={"category_ids": [sci["id"]]}).json["updated"] == 1
    assert client.post("/api/game/next", json={"category_ids": [sci["id"]]}).json["card"] is not None


def test_import_is_all_or_nothing_and_skips_duplicates(client):
    bad = CSV + "Science,,,,,,\n"
    r = upload(client, bad)
    assert r.status_code == 400
    assert r.json["errors"][0]["line"] == 4
    assert client.get("/api/cards").json["total"] == 0

    upload(client, CSV)
    r = upload(client, CSV)
    assert r.json["created"] == 0 and r.json["skipped"] == 2


def test_semicolon_csv_and_export_roundtrip(client):
    upload(client, CSV.replace(",", ";"))
    assert client.get("/api/cards").json["total"] == 2
    exported = client.get("/api/export").data.decode("utf-8-sig")
    edited = exported.replace("Water", "H2O water")
    r = upload(client, edited)
    assert r.json["updated"] == 2 and r.json["created"] == 0
    assert client.get("/api/cards?q=H2O water").json["total"] == 1


def test_crud_and_search(client):
    body = {"category": "Pop culture", "question": "Q?", "answer": "A",
            "hints": [{"text": "h1"}, {"text": ""}, {"text": "h3"}]}
    card = client.post("/api/cards", json=body).json
    assert [h["text"] for h in card["hints"]] == ["h1", "h3"]

    body["answer"] = "B"
    assert client.put(f"/api/cards/{card['id']}", json=body).json["answer"] == "B"
    assert client.get("/api/cards?q=h3").json["total"] == 1
    assert client.post("/api/cards", json={"category": "X"}).status_code == 400

    cat_id = client.get("/api/categories").json[0]["id"]
    assert client.delete(f"/api/categories/{cat_id}").status_code == 409
    client.delete(f"/api/cards/{card['id']}")
    assert client.delete(f"/api/categories/{cat_id}").status_code == 200


def test_pages_served(client):
    assert client.get("/").status_code == 200
    assert client.get("/admin").status_code == 200


def test_search_ignores_case_for_latvian_letters(client):
    client.post("/api/cards", json={"category": "Bioloģija", "question": "Lielākais orgāns?", "answer": "Āda"})
    assert client.get("/api/cards?q=āda").json["total"] == 1
    assert client.get("/api/cards?q=LIELĀKAIS").json["total"] == 1
