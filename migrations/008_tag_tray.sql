-- Bambu-spools hebben twee tags (één per zijkant) met hetzelfde "tray UID". Daarmee wordt de tweede
-- tag automatisch herkend zodra de eerste gekoppeld is.
ALTER TABLE tags ADD COLUMN tray_uid TEXT;
CREATE INDEX idx_tags_tray ON tags (tray_uid);
