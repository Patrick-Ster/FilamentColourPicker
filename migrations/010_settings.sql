-- Instellingen die je in de app wijzigt (Meer → Instellingen). Een rij overschrijft de standaard
-- (op de server: de omgevingsvariabele, bv. LOW_STOCK_GRAMS). Waarde als JSON.
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
