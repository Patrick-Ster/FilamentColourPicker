-- RFID/NFC-tags. Een tag hoort bij een filament (sample) óf bij een spool.
CREATE TABLE tags (
    uid          TEXT PRIMARY KEY,
    filament_id  TEXT REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE CASCADE,
    spool_id     INTEGER REFERENCES spools (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT,
    CHECK ((filament_id IS NULL) <> (spool_id IS NULL))
);

CREATE INDEX idx_tags_filament ON tags (filament_id);
CREATE INDEX idx_tags_spool ON tags (spool_id);
