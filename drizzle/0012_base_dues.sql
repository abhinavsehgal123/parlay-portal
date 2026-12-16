CREATE TABLE `base_dues` (
	`id` text PRIMARY KEY NOT NULL,
	`season` text NOT NULL,
	`week` integer NOT NULL,
	`member` text NOT NULL,
	`points` real NOT NULL,
	`source` text NOT NULL,
	`recorded_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `base_dues_season_week` ON `base_dues` (`season`,`week`);
