# tu_zini

A simple quiz card game for a game master. Flask + SQLite + vanilla JS (no build step).

## Run

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python app.py          # http://localhost:8765  (admin: /admin)
.venv/bin/pytest -q              # tests
```

### On a phone

Start the server so other devices on your Wi-Fi can reach it, then open `http://<your-mac's-ip>:8765` on the phone:

```bash
HOST=0.0.0.0 .venv/bin/python app.py
ipconfig getifaddr en0           # prints your Mac's IP address
```

Use "Add to Home Screen" (Safari share menu, or the Chrome menu) to get an app icon that opens full screen.
With `HOST=0.0.0.0` the debugger and auto-reload are switched off, and anyone on the same network can open the admin page.

Env vars: `HOST` (default `127.0.0.1`), `TU_ZINI_DB` (default `./tu_zini.db`), `TU_ZINI_UPLOADS` (default `./uploads`), `PORT`.

## Views

- **Game** (`/`): pick categories, draw a random card, reveal hint 1, 2, 3, then the answer.
  Keys: Space/→ next, ← back, N new card, F fullscreen.
  A drawn card is flagged as seen (`cards.seen_at`) and is never drawn again.
- **Admin** (`/admin`): CSV import/export, image upload, categories (rename, color, delete empty),
  card search/edit/create/delete, and "Return to deck" to un-see cards (for fixing mistakes).

## Data model

```
categories(id, name UNIQUE NOCASE, color)
cards(id, category_id → categories, question, question_image, answer, answer_image,
      seen_at NULL|timestamp, created_at, updated_at)
hints(id, card_id → cards ON DELETE CASCADE, position 1..3, text, image)
```

## CSV format

Required columns: `category, question, answer`.
Optional: `question_image, hint1, hint1_image, hint2, hint2_image, hint3, hint3_image, answer_image, id`.

- UTF-8; the delimiter can be `,`, `;` or tab.
- Image values: a URL, or the file name of an image uploaded in admin (e.g. `eiffel.jpg`).
- Categories are created automatically.
- A row with an `id` updates that card, so you can export, edit and re-import.
- Rows identical to an existing card (same category, question and answer) are skipped.
- Any invalid row aborts the whole import, and errors are reported by line.

See `static/sample.csv`.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/categories` | with `total` / `remaining` counts |
| PUT/DELETE | `/api/categories/<id>` | rename/recolor; delete only if empty |
| GET | `/api/cards?q=&category_id=&seen=yes\|no&page=` | search, 50 per page |
| GET/POST/PUT/DELETE | `/api/cards[/<id>]` | CRUD |
| POST | `/api/cards/<id>/unsee` | put one card back into the deck |
| POST | `/api/game/next` `{category_ids}` | random unseen card, marked seen |
| POST | `/api/admin/unsee` `{category_ids}` | put seen cards back into the deck |
| POST | `/api/import` (multipart `file`) | CSV import |
| GET | `/api/export` | CSV export |
| POST | `/api/upload` (multipart `files`) | images → `/media/<name>` |
