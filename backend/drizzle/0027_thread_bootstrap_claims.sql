CREATE TABLE "portal_chat_thread_bootstraps" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"thread_id" integer NOT NULL,
	"contact_id" integer NOT NULL,
	"inbox_id" integer NOT NULL,
	"base_url" text NOT NULL,
	"account_id" integer NOT NULL,
	"owner_token" text NOT NULL,
	"proposed_source_id" text NOT NULL,
	"source_id" text,
	"expected_source_id" text,
	"expected_conversation_id" integer,
	"result_conversation_id" integer,
	"phase" text NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_chat_bootstrap_phase_check" CHECK ("portal_chat_thread_bootstraps"."phase" in ('preparing', 'creating', 'complete', 'conflict')),
	CONSTRAINT "portal_chat_bootstrap_creating_source_check" CHECK ("portal_chat_thread_bootstraps"."phase" <> 'creating' or "portal_chat_thread_bootstraps"."source_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "portal_chat_thread_bootstraps" ADD CONSTRAINT "portal_chat_thread_bootstraps_tenant_id_portal_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."portal_tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_chat_thread_bootstraps" ADD CONSTRAINT "portal_chat_thread_bootstraps_thread_id_portal_chat_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."portal_chat_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_chat_bootstrap_thread_unique" ON "portal_chat_thread_bootstraps" USING btree ("tenant_id","thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_chat_bootstrap_contact_unique" ON "portal_chat_thread_bootstraps" USING btree ("tenant_id","contact_id","inbox_id");