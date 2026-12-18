CREATE TABLE "logic_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"track_id" uuid NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"file_size" bigint NOT NULL,
	"multipart_id" text,
	"completed_digest" text,
	"expires_at" timestamp NOT NULL,
	CONSTRAINT "logic_upload_size" CHECK ("logic_uploads"."file_size" > 524288000 AND "logic_uploads"."file_size" <= 8589934592)
);
--> statement-breakpoint
CREATE INDEX "logic_uploads_user_id_index" ON "logic_uploads" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "logic_uploads_expires_at_index" ON "logic_uploads" USING btree ("expires_at");