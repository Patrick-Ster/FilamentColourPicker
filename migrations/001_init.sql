CREATE TABLE filaments (
    id                   TEXT PRIMARY KEY CHECK (id GLOB 'F[0-9][0-9][0-9]'),
    brand                TEXT NOT NULL,
    material             TEXT NOT NULL,
    color_name           TEXT NOT NULL,
    color_hex            TEXT NOT NULL,
    extra_colors         TEXT,
    finish               TEXT,
    slicer_profile       TEXT,
    nozzle_temp_first    INTEGER,
    nozzle_temp          INTEGER,
    bed_temp             INTEGER,
    flow_ratio           REAL,
    pressure_advance     REAL,
    retraction_length    REAL,
    retraction_speed     REAL,
    max_volumetric_speed REAL,
    dry_temp             INTEGER,
    dry_hours            REAL,
    calibrated_at        TEXT,
    notes                TEXT,
    photo                TEXT,
    archived             INTEGER NOT NULL DEFAULT 0,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);

CREATE INDEX idx_filaments_material ON filaments (material);
CREATE INDEX idx_filaments_archived ON filaments (archived);
