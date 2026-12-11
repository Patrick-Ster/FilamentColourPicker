-- Kalibratie per nozzle: afwijkende waarden voor een andere nozzle (0.6, 0.2, "0.4 HF", …).
-- De waarden op het filament zelf gelden voor de standaardnozzle (DEFAULT_NOZZLE, meestal 0.4);
-- een lege waarde in een variant betekent "zelfde als standaard".
CREATE TABLE variants (
    filament_id          TEXT NOT NULL REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE CASCADE,
    nozzle               TEXT NOT NULL,
    nozzle_temp_first    INTEGER,
    nozzle_temp          INTEGER,
    bed_temp             INTEGER,
    flow_ratio           REAL,
    pressure_advance     REAL,
    retraction_length    REAL,
    retraction_speed     REAL,
    max_volumetric_speed REAL,
    calibrated_at        TEXT,
    notes                TEXT,
    updated_at           TEXT NOT NULL,
    PRIMARY KEY (filament_id, nozzle)
);
