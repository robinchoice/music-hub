CREATE INDEX "users_studio_logo_key_index" ON "users" USING btree ("studio_logo_key");--> statement-breakpoint
CREATE INDEX "projects_cover_image_url_index" ON "projects" USING btree ("cover_image_url");--> statement-breakpoint
CREATE INDEX "stem_revisions_file_key_index" ON "stem_revisions" USING btree ("file_key");--> statement-breakpoint
CREATE INDEX "stem_revisions_created_by_id_index" ON "stem_revisions" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "stems_file_key_index" ON "stems" USING btree ("file_key");--> statement-breakpoint
CREATE INDEX "stems_created_by_id_index" ON "stems" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "tracks_cover_image_url_index" ON "tracks" USING btree ("cover_image_url");--> statement-breakpoint
CREATE INDEX "versions_original_file_key_index" ON "versions" USING btree ("original_file_key");--> statement-breakpoint
CREATE INDEX "versions_stream_file_key_index" ON "versions" USING btree ("stream_file_key");--> statement-breakpoint
CREATE INDEX "versions_waveform_data_key_index" ON "versions" USING btree ("waveform_data_key");--> statement-breakpoint
CREATE INDEX "versions_created_by_id_index" ON "versions" USING btree ("created_by_id");--> statement-breakpoint
CREATE INDEX "project_files_created_by_id_index" ON "project_files" USING btree ("created_by_id");