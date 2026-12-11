-- Prijs en winkel per spool; kosten per verbruiksregel (prijs × gram / netto gewicht, op dat moment).
ALTER TABLE spools ADD COLUMN price REAL;
ALTER TABLE spools ADD COLUMN shop TEXT;
ALTER TABLE usage ADD COLUMN cost REAL;
