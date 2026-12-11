-- Logboek van wijzigingen aan filamenten en nozzle-varianten: wie, wanneer, oud → nieuw.
-- `before`/`after` zijn JSON met alleen de gewijzigde velden. Blijft bewaard als het filament
-- verwijderd wordt (filament_id wordt dan NULL; `label` zegt nog welk filament het was).
CREATE TABLE history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    filament_id TEXT REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE SET NULL,
    label       TEXT NOT NULL,
    kind        TEXT NOT NULL,
    nozzle      TEXT,
    before      TEXT NOT NULL DEFAULT '{}',
    after       TEXT NOT NULL DEFAULT '{}',
    user        TEXT,
    created_at  TEXT NOT NULL
);

CREATE INDEX idx_history_filament ON history (filament_id, id);
