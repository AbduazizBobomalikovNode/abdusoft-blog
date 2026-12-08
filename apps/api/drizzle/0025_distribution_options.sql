CREATE TABLE "distribution_choices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"preset_key" text,
	"version_id" uuid,
	"set_by" text,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "distribution_choices_kind_chk" CHECK (("distribution_choices"."kind" = 'preset' and "distribution_choices"."preset_key" is not null and "distribution_choices"."version_id" is null) or ("distribution_choices"."kind" = 'version' and "distribution_choices"."version_id" is not null and "distribution_choices"."preset_key" is null))
);
--> statement-breakpoint
ALTER TABLE "distribution_versions" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "distribution_versions" ADD COLUMN "base_preset" text;--> statement-breakpoint
ALTER TABLE "distributions" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "distributions" ADD COLUMN "preset_key" text;--> statement-breakpoint
ALTER TABLE "distribution_choices" ADD CONSTRAINT "distribution_choices_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_choices" ADD CONSTRAINT "distribution_choices_version_id_distribution_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."distribution_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_choices" ADD CONSTRAINT "distribution_choices_set_by_user_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "distribution_choices_post_provider_idx" ON "distribution_choices" USING btree ("post_id","provider");--> statement-breakpoint
INSERT INTO "distribution_choices" ("post_id", "provider", "kind", "version_id", "set_at")
SELECT "post_id", "provider", 'version', "id", "updated_at"
FROM "distribution_versions"
WHERE "is_primary" = true;
