-- Printopdrachten uit de slicer (nabewerkingsscript) of handmatig gepland. Bij "klaar" (Home Assistant
-- of de app) wordt per filament het geplande gewicht van de voorraad afgeboekt.
CREATE TABLE jobs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    printer      TEXT,
    status       TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'printing', 'done', 'cancelled')),
    source       TEXT NOT NULL DEFAULT 'slicer' CHECK (source IN ('slicer', 'manual')),
    slicer       TEXT,             -- "OrcaSlicer 2.3.1", uit de G-code
    est_seconds  INTEGER,          -- geschatte printtijd
    fraction     REAL,             -- deel dat geprint is bij afronden (1 = helemaal, 0 = niets)
    created_at   TEXT NOT NULL,
    started_at   TEXT,
    finished_at  TEXT
);
CREATE INDEX idx_jobs_status ON jobs (status, created_at);

CREATE TABLE job_filaments (
    job_id       INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    idx          INTEGER NOT NULL,  -- filamentslot in de slicer (0 = eerste)
    profile      TEXT,              -- filamentprofielnaam uit de slicer
    filament_id  TEXT REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE SET NULL,
    grams        REAL NOT NULL,     -- gepland gewicht
    spool_id     INTEGER REFERENCES spools (id) ON DELETE SET NULL,  -- afgeboekt van (na afronden)
    used         INTEGER,           -- werkelijk afgeboekt (gram)
    PRIMARY KEY (job_id, idx)
);
