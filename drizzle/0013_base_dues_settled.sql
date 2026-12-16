ALTER TABLE `base_dues` ADD `settled_at` text;
--> statement-breakpoint
ALTER TABLE `base_dues` ADD `settled_note` text DEFAULT '' NOT NULL;
