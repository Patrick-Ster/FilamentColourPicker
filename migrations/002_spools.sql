-- Voorraad: spools per filament. Restant = gewogen bruto gewicht − gewicht lege spool.
CREATE TABLE spools (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    filament_id TEXT NOT NULL REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE CASCADE,
    net_weight  INTEGER NOT NULL CHECK (net_weight > 0),
    tare_weight INTEGER CHECK (tare_weight IS NULL OR tare_weight >= 0),
    remaining   INTEGER NOT NULL CHECK (remaining >= 0),
    status      TEXT NOT NULL CHECK (status IN ('sealed', 'open', 'empty')),
    weighed_at  TEXT,
    opened_at   TEXT,
    dried_at    TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX idx_spools_filament ON spools (filament_id);
