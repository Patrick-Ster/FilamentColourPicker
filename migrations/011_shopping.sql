-- Bestellijst: filamenten die je met de hand op de lijst zet (manual) of als besteld afvinkt (ordered_at).
-- Filamenten die bijna op zijn, staan er vanzelf op en hebben alleen een rij als ze afgevinkt zijn.
-- Een rij vervalt zodra er een spool bijkomt die nieuwer is dan de rij (de bestelling is binnen).
CREATE TABLE shopping (
    filament_id TEXT PRIMARY KEY REFERENCES filaments (id) ON UPDATE CASCADE ON DELETE CASCADE,
    manual      INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
    ordered_at  TEXT,
    created_at  TEXT NOT NULL
);
