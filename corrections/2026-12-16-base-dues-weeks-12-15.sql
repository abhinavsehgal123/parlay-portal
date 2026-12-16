-- Bases owed for Weeks 12-15 (2026 Season), requested by the commissioner, 2026-12-16.
-- Each week's $10 base is owed by the lowest scorer in the previous Sleeper week of
-- the league's fantasy league (Old Friends Fantasy), read from Sleeper's public API:
--   Week 12: Griff, 72.28 in Sleeper week 11 (next: Seed 88.90)
--   Week 13: Jp,    79.58 in Sleeper week 12 (next: Griff 80.58)
--   Week 14: Seed,  66.44 in Sleeper week 13 (next: Kith 79.04)
--   Week 15: Jp,    92.10 in Sleeper week 14 (next: Seed 96.38)
-- No base payment from them for these weeks was found in the commissioner's Venmo
-- email. This records who owes; it records no money. A week already recorded is
-- left as it is, so running this twice changes nothing.

INSERT INTO base_dues (id, season, week, member, points, source, recorded_at) VALUES
  ('2026 Season|12', '2026 Season', 12, 'Griff', 72.28, 'sleeper', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2026 Season|13', '2026 Season', 13, 'Jp', 79.58, 'sleeper', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2026 Season|14', '2026 Season', 14, 'Seed', 66.44, 'sleeper', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2026 Season|15', '2026 Season', 15, 'Jp', 92.10, 'sleeper', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(season, week) DO NOTHING;
