CREATE INDEX "comments_status_created_idx" ON "comments" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comments_created_idx" ON "comments" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comments_parent_idx" ON "comments" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "comments_author_token_idx" ON "comments" USING btree ("author_token_hash") WHERE "comments"."author_token_hash" is not null;--> statement-breakpoint
CREATE INDEX "comments_tg_user_idx" ON "comments" USING btree ("tg_user_id") WHERE "comments"."tg_user_id" is not null;