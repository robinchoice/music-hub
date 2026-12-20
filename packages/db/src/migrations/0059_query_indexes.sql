CREATE INDEX "passkeys_user_id_index" ON "passkeys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "update_deliveries_attempted_at_index" ON "update_deliveries" USING btree ("attempted_at");--> statement-breakpoint
CREATE INDEX "update_deliveries_pending_index" ON "update_deliveries" USING btree ("created_at") WHERE "update_deliveries"."status" = 'pending';