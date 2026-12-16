-- Week 12 (2026 Season) base marked settled, requested by the commissioner, 2026-12-16.
-- Griff owed the Week 12 base (lowest in Sleeper week 11). The commissioner reports
-- that someone else handled the bet that week, so the base is not owed to him. No
-- payment is recorded, since none was made to the commissioner. Applies only while
-- the week is unsettled, so running this twice changes nothing.

UPDATE base_dues SET settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), settled_note = 'Someone else handled the bet that week'
WHERE id = '2026 Season|12' AND member = 'Griff' AND settled_at IS NULL;
