-- Spool in een printer (met optioneel slotnummer, bv. AMS/ACE) en een log van verbruik.
ALTER TABLE spools ADD COLUMN printer TEXT;
ALTER TABLE spools ADD COLUMN slot INTEGER;

CREATE INDEX idx_spools_printer ON spools (printer, slot);

-- Elk verbruik: na een print (Home Assistant), handmatig, of het verschil bij een weging.
CREATE TABLE usage (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    spool_id    INTEGER REFERENCES spools (id) ON DELETE SET NULL,
    filament_id TEXT REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE CASCADE,
    grams       INTEGER NOT NULL,
    source      TEXT NOT NULL CHECK (source IN ('print', 'manual', 'weigh')),
    job         TEXT,
    created_at  TEXT NOT NULL
);

CREATE INDEX idx_usage_filament ON usage (filament_id, created_at);
CREATE INDEX idx_usage_created ON usage (created_at);
