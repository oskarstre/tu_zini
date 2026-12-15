"""Tu zini? — a tiny quiz card game. Flask + SQLite, no auth."""

import csv
import io
import os
import sqlite3
import uuid

from flask import Flask, Response, current_app, g, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PAGE_SIZE = 50
MAX_HINTS = 3
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}
PALETTE = [
    "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#42d4f4",
    "#f032e6", "#9a6324", "#469990", "#808000", "#000075", "#a9a9a9",
]
CSV_FIELDS = [
    "id", "category", "question", "question_image",
    "hint1", "hint1_image", "hint2", "hint2_image", "hint3", "hint3_image",
    "answer", "answer_image",
]
CARD_SELECT = (
    "SELECT c.*, cat.name AS category, cat.color AS category_color "
    "FROM cards c JOIN categories cat ON cat.id = c.category_id"
)


class ValidationError(Exception):
    pass


# --------------------------------------------------------------------------- db

def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(current_app.config["DB_PATH"])
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
        # SQLite's LIKE only ignores case for ASCII; this handles Ā/ā, Š/š, etc.
        g.db.create_function("ulower", 1, lambda v: v.lower() if isinstance(v, str) else v, deterministic=True)
    return g.db


def init_db(path):
    conn = sqlite3.connect(path)
    with open(os.path.join(BASE_DIR, "schema.sql"), encoding="utf-8") as f:
        conn.executescript(f.read())
    conn.close()


# ---------------------------------------------------------------------- helpers

def norm_image(value):
    """'' -> None, URLs and absolute paths kept, bare file names -> /media/<name>."""
    v = (value or "").strip()
    if not v:
        return None
    if v.startswith(("http://", "https://", "/")):
        return v
    return "/media/" + v


def clean_card(data):
    """Validate a card payload {category, question, question_image, hints[], answer, answer_image}."""
    hints = []
    for h in data.get("hints") or []:
        text = (h.get("text") or "").strip()
        image = norm_image(h.get("image"))
        if text or image:
            hints.append({"text": text, "image": image})
    card = {
        "category": (data.get("category") or "").strip(),
        "question": (data.get("question") or "").strip(),
        "question_image": norm_image(data.get("question_image")),
        "answer": (data.get("answer") or "").strip(),
        "answer_image": norm_image(data.get("answer_image")),
        "hints": hints,
    }
    errors = []
    if not card["category"]:
        errors.append("jānorāda kategorija")
    if not card["question"] and not card["question_image"]:
        errors.append("jānorāda jautājuma teksts vai attēls")
    if not card["answer"] and not card["answer_image"]:
        errors.append("jānorāda atbildes teksts vai attēls")
    if len(hints) > MAX_HINTS:
        errors.append(f"ne vairāk kā {MAX_HINTS} mājieni")
    if errors:
        raise ValidationError("; ".join(errors))
    return card


def category_id(conn, name):
    row = conn.execute("SELECT id FROM categories WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    count = conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0]
    cur = conn.execute(
        "INSERT INTO categories (name, color) VALUES (?, ?)",
        (name, PALETTE[count % len(PALETTE)]),
    )
    return cur.lastrowid


def save_card(conn, card, card_id=None):
    cat_id = category_id(conn, card["category"])
    values = (cat_id, card["question"], card["question_image"], card["answer"], card["answer_image"])
    if card_id is None:
        cur = conn.execute(
            "INSERT INTO cards (category_id, question, question_image, answer, answer_image) "
            "VALUES (?, ?, ?, ?, ?)",
            values,
        )
        card_id = cur.lastrowid
    else:
        conn.execute(
            "UPDATE cards SET category_id = ?, question = ?, question_image = ?, answer = ?, "
            "answer_image = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            values + (card_id,),
        )
        conn.execute("DELETE FROM hints WHERE card_id = ?", (card_id,))
    conn.executemany(
        "INSERT INTO hints (card_id, position, text, image) VALUES (?, ?, ?, ?)",
        [(card_id, i + 1, h["text"], h["image"]) for i, h in enumerate(card["hints"])],
    )
    return card_id


def card_dict(conn, row):
    hints = conn.execute(
        "SELECT text, image FROM hints WHERE card_id = ? ORDER BY position", (row["id"],)
    ).fetchall()
    return {
        "id": row["id"],
        "category": row["category"],
        "category_color": row["category_color"],
        "question": row["question"],
        "question_image": row["question_image"],
        "hints": [{"text": h["text"], "image": h["image"]} for h in hints],
        "answer": row["answer"],
        "answer_image": row["answer_image"],
        "seen_at": row["seen_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def fetch_card(conn, card_id):
    row = conn.execute(f"{CARD_SELECT} WHERE c.id = ?", (card_id,)).fetchone()
    return card_dict(conn, row) if row else None


def csv_row_to_input(row):
    get = lambda k: row.get(k) or ""  # noqa: E731
    return {
        "category": get("category"),
        "question": get("question"),
        "question_image": get("question_image"),
        "hints": [{"text": get(f"hint{i}"), "image": get(f"hint{i}_image")} for i in range(1, MAX_HINTS + 1)],
        "answer": get("answer"),
        "answer_image": get("answer_image"),
    }


def id_filter(ids):
    """Return (sql_fragment, params) for an optional category id list."""
    ids = [int(i) for i in ids or []]
    if not ids:
        return "", []
    return f" AND c.category_id IN ({','.join('?' * len(ids))})", ids


# -------------------------------------------------------------------------- app

def create_app(db_path=None, upload_dir=None):
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.config["DB_PATH"] = db_path or os.environ.get("TU_ZINI_DB", os.path.join(BASE_DIR, "tu_zini.db"))
    app.config["UPLOAD_DIR"] = upload_dir or os.environ.get("TU_ZINI_UPLOADS", os.path.join(BASE_DIR, "uploads"))
    app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024
    os.makedirs(app.config["UPLOAD_DIR"], exist_ok=True)
    init_db(app.config["DB_PATH"])

    @app.teardown_appcontext
    def close_db(_exc):
        conn = g.pop("db", None)
        if conn is not None:
            conn.close()

    @app.errorhandler(ValidationError)
    def on_validation_error(err):
        return jsonify(error=str(err)), 400

    # ---- pages
    @app.get("/")
    def game_page():
        return app.send_static_file("game.html")

    @app.get("/admin")
    def admin_page():
        return app.send_static_file("admin.html")

    @app.get("/media/<path:name>")
    def media(name):
        return send_from_directory(app.config["UPLOAD_DIR"], name)

    # ---- categories
    @app.get("/api/categories")
    def list_categories():
        rows = get_db().execute(
            "SELECT cat.id, cat.name, cat.color, COUNT(c.id) AS total, "
            "COUNT(c.id) - COUNT(c.seen_at) AS remaining "
            "FROM categories cat LEFT JOIN cards c ON c.category_id = cat.id "
            "GROUP BY cat.id ORDER BY cat.name"
        ).fetchall()
        return jsonify([dict(r) for r in rows])

    @app.put("/api/categories/<int:cat_id>")
    def update_category(cat_id):
        data = request.get_json(force=True)
        name = (data.get("name") or "").strip()
        color = (data.get("color") or "").strip() or "#888888"
        if not name:
            raise ValidationError("jānorāda nosaukums")
        conn = get_db()
        try:
            cur = conn.execute("UPDATE categories SET name = ?, color = ? WHERE id = ?", (name, color, cat_id))
        except sqlite3.IntegrityError:
            return jsonify(error=f"kategorija '{name}' jau eksistē"), 409
        if cur.rowcount == 0:
            return jsonify(error="nav atrasts"), 404
        conn.commit()
        return jsonify(ok=True)

    @app.delete("/api/categories/<int:cat_id>")
    def delete_category(cat_id):
        conn = get_db()
        if conn.execute("SELECT 1 FROM cards WHERE category_id = ? LIMIT 1", (cat_id,)).fetchone():
            return jsonify(error="kategorijā vēl ir kārtis"), 409
        conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))
        conn.commit()
        return jsonify(ok=True)

    # ---- cards
    @app.get("/api/cards")
    def list_cards():
        where, params = ["1 = 1"], []
        q = request.args.get("q", "").strip()
        if q:
            like = f"%{q.lower()}%"
            where.append(
                "(ulower(c.question) LIKE ? OR ulower(c.answer) LIKE ? OR EXISTS "
                "(SELECT 1 FROM hints h WHERE h.card_id = c.id AND ulower(h.text) LIKE ?))"
            )
            params += [like, like, like]
        cat = request.args.get("category_id", type=int)
        if cat:
            where.append("c.category_id = ?")
            params.append(cat)
        seen = request.args.get("seen")
        if seen == "yes":
            where.append("c.seen_at IS NOT NULL")
        elif seen == "no":
            where.append("c.seen_at IS NULL")
        page = max(request.args.get("page", 1, type=int), 1)
        clause = " WHERE " + " AND ".join(where)
        conn = get_db()
        total = conn.execute(f"SELECT COUNT(*) FROM cards c{clause}", params).fetchone()[0]
        rows = conn.execute(
            f"{CARD_SELECT}{clause} ORDER BY c.id DESC LIMIT ? OFFSET ?",
            params + [PAGE_SIZE, (page - 1) * PAGE_SIZE],
        ).fetchall()
        return jsonify(
            total=total, page=page, page_size=PAGE_SIZE,
            cards=[card_dict(conn, r) for r in rows],
        )

    @app.get("/api/cards/<int:card_id>")
    def get_card(card_id):
        card = fetch_card(get_db(), card_id)
        return jsonify(card) if card else (jsonify(error="nav atrasts"), 404)

    @app.post("/api/cards")
    def create_card():
        card = clean_card(request.get_json(force=True))
        conn = get_db()
        card_id = save_card(conn, card)
        conn.commit()
        return jsonify(fetch_card(conn, card_id)), 201

    @app.put("/api/cards/<int:card_id>")
    def update_card(card_id):
        conn = get_db()
        if not conn.execute("SELECT 1 FROM cards WHERE id = ?", (card_id,)).fetchone():
            return jsonify(error="nav atrasts"), 404
        save_card(conn, clean_card(request.get_json(force=True)), card_id)
        conn.commit()
        return jsonify(fetch_card(conn, card_id))

    @app.delete("/api/cards/<int:card_id>")
    def delete_card(card_id):
        conn = get_db()
        conn.execute("DELETE FROM cards WHERE id = ?", (card_id,))
        conn.commit()
        return jsonify(ok=True)

    @app.post("/api/cards/<int:card_id>/unsee")
    def unsee_card(card_id):
        """Admin-only escape hatch: put a seen card back into the deck."""
        conn = get_db()
        conn.execute("UPDATE cards SET seen_at = NULL WHERE id = ?", (card_id,))
        conn.commit()
        return jsonify(ok=True)

    # ---- game
    @app.post("/api/game/next")
    def next_card():
        """Draw a random unseen card and flag it as seen, so it is never drawn again."""
        data = request.get_json(silent=True) or {}
        frag, params = id_filter(data.get("category_ids"))
        conn = get_db()
        row = conn.execute(
            f"{CARD_SELECT} WHERE c.seen_at IS NULL{frag} ORDER BY RANDOM() LIMIT 1", params
        ).fetchone()
        if row is None:
            return jsonify(card=None, remaining=0)
        conn.execute("UPDATE cards SET seen_at = CURRENT_TIMESTAMP WHERE id = ?", (row["id"],))
        conn.commit()
        remaining = conn.execute(
            f"SELECT COUNT(*) FROM cards c WHERE c.seen_at IS NULL{frag}", params
        ).fetchone()[0]
        return jsonify(card=fetch_card(conn, row["id"]), remaining=remaining)

    @app.post("/api/admin/unsee")
    def unsee_many():
        """Admin-only: put all seen cards (optionally only some categories) back into the deck."""
        data = request.get_json(silent=True) or {}
        frag, params = id_filter(data.get("category_ids"))
        conn = get_db()
        cur = conn.execute(f"UPDATE cards AS c SET seen_at = NULL WHERE c.seen_at IS NOT NULL{frag}", params)
        conn.commit()
        return jsonify(updated=cur.rowcount)

    # ---- import / export
    @app.post("/api/import")
    def import_csv():
        f = request.files.get("file")
        if f is None:
            raise ValidationError("fails nav augšupielādēts")
        try:
            text = f.read().decode("utf-8-sig")
        except UnicodeDecodeError:
            raise ValidationError("failam jābūt CSV ar UTF-8 kodējumu")
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        reader = csv.DictReader(io.StringIO(text), dialect=dialect)
        if not reader.fieldnames:
            raise ValidationError("CSV fails ir tukšs")
        reader.fieldnames = [(h or "").strip().lower() for h in reader.fieldnames]
        missing = {"category", "question", "answer"} - set(reader.fieldnames)
        if missing:
            raise ValidationError(f"trūkst kolonnu: {', '.join(sorted(missing))}")

        conn = get_db()
        errors, rows = [], []
        for line, row in enumerate(reader, start=2):
            values = [v for k, v in row.items() if k is not None and isinstance(v, str)]
            if not any(v.strip() for v in values):
                continue  # blank line
            try:
                card = clean_card(csv_row_to_input(row))
                raw_id = (row.get("id") or "").strip()
                card_id = None
                if raw_id:
                    if not raw_id.isdigit():
                        raise ValidationError(f"nederīgs id '{raw_id}'")
                    card_id = int(raw_id)
                    if not conn.execute("SELECT 1 FROM cards WHERE id = ?", (card_id,)).fetchone():
                        raise ValidationError(f"kārts ar id {card_id} neeksistē")
                rows.append((card_id, card))
            except ValidationError as e:
                errors.append({"line": line, "error": str(e)})
        if errors:
            # All-or-nothing: fix the file and re-import, no half-imported decks.
            return jsonify(created=0, updated=0, skipped=0, errors=errors), 400

        created = updated = skipped = 0
        try:
            for card_id, card in rows:
                if card_id is not None:
                    save_card(conn, card, card_id)
                    updated += 1
                    continue
                dup = conn.execute(
                    "SELECT 1 FROM cards c JOIN categories cat ON cat.id = c.category_id "
                    "WHERE cat.name = ? AND c.question = ? AND c.answer = ?",
                    (card["category"], card["question"], card["answer"]),
                ).fetchone()
                if dup:
                    skipped += 1
                    continue
                save_card(conn, card)
                created += 1
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return jsonify(created=created, updated=updated, skipped=skipped, errors=[])

    @app.get("/api/export")
    def export_csv():
        conn = get_db()
        out = io.StringIO()
        writer = csv.DictWriter(out, fieldnames=CSV_FIELDS)
        writer.writeheader()
        for row in conn.execute(f"{CARD_SELECT} ORDER BY c.id").fetchall():
            card = card_dict(conn, row)
            line = {k: card.get(k) or "" for k in CSV_FIELDS if not k.startswith("hint")}
            for i, h in enumerate(card["hints"], start=1):
                line[f"hint{i}"] = h["text"]
                line[f"hint{i}_image"] = h["image"] or ""
            writer.writerow(line)
        return Response(
            "﻿" + out.getvalue(),  # BOM so Excel opens UTF-8 correctly
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=cards.csv"},
        )

    @app.post("/api/upload")
    def upload_images():
        """Upload images, keeping their file names so CSV rows can reference them."""
        saved, errors = [], []
        for f in request.files.getlist("files"):
            name = secure_filename(f.filename or "")
            stem, ext = os.path.splitext(name)
            if ext.lower() not in IMAGE_EXTS:
                errors.append(f"{f.filename}: nav attēls")
                continue
            if not stem:
                stem = uuid.uuid4().hex[:8]
            final = f"{stem}{ext.lower()}"
            while os.path.exists(os.path.join(app.config["UPLOAD_DIR"], final)):
                final = f"{stem}-{uuid.uuid4().hex[:6]}{ext.lower()}"
            f.save(os.path.join(app.config["UPLOAD_DIR"], final))
            saved.append({"name": f.filename, "path": f"/media/{final}"})
        return jsonify(saved=saved, errors=errors), (200 if saved or not errors else 400)

    return app


if __name__ == "__main__":
    # HOST=0.0.0.0 makes the game reachable from phones on the same Wi-Fi.
    # The debugger can run arbitrary code, so it is only enabled for local-only use.
    host = os.environ.get("HOST", "127.0.0.1")
    create_app().run(host=host, port=int(os.environ.get("PORT", 8765)), debug=host in ("127.0.0.1", "localhost"))
