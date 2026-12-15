-- Tu zini? card game schema (SQLite)

CREATE TABLE IF NOT EXISTS categories (
    id    INTEGER PRIMARY KEY,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL DEFAULT '#888888'
);

CREATE TABLE IF NOT EXISTS cards (
    id             INTEGER PRIMARY KEY,
    category_id    INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    question       TEXT NOT NULL DEFAULT '',
    question_image TEXT,                 -- URL or /media/<file>
    answer         TEXT NOT NULL DEFAULT '',
    answer_image   TEXT,
    seen_at        TEXT,                 -- NULL = still in the deck; set when drawn, never drawn again
    created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS hints (
    id       INTEGER PRIMARY KEY,
    card_id  INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
    text     TEXT NOT NULL DEFAULT '',
    image    TEXT,
    UNIQUE (card_id, position)
);

CREATE INDEX IF NOT EXISTS idx_cards_category_seen ON cards(category_id, seen_at);
