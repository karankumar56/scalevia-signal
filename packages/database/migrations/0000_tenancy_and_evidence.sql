CREATE TYPE "public"."data_status" AS ENUM('confirmed', 'estimated', 'inferred', 'not_found', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."invitation_status" AS ENUM('pending', 'accepted', 'revoked', 'expired');--> statement-breakpoint
CREATE TYPE "public"."organization_role" AS ENUM('owner', 'administrator', 'manager', 'researcher', 'sales_representative', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."source_kind" AS ENUM('search', 'crawl', 'directory', 'registry', 'social', 'enrichment', 'validation', 'dataset', 'fixture');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('pending_verification', 'active', 'suspended', 'deletion_requested', 'deleted');--> statement-breakpoint
CREATE TABLE "app_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_subject" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"status" "user_status" DEFAULT 'pending_verification' NOT NULL,
	"email_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"detail" text,
	"request_id" text,
	"actor_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_event_action_not_blank" CHECK (length(trim("audit_event"."action")) > 0)
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "organization_role" NOT NULL,
	"status" "invitation_status" DEFAULT 'pending' NOT NULL,
	"invited_by_user_id" uuid,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitation_expiry_after_creation" CHECK ("invitation"."expires_at" > "invitation"."created_at")
);
--> statement-breakpoint
CREATE TABLE "membership" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "organization_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "organization_name_not_blank" CHECK (length(trim("organization"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "workspace" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "workspace_organization_id_pair" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "workspace_member" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "evidence_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"source_name" text NOT NULL,
	"source_kind" "source_kind" NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"excerpt" text NOT NULL,
	"field_name" text NOT NULL,
	"data_status" "data_status" NOT NULL,
	"confidence_bps" integer NOT NULL,
	"restrictions" text[] DEFAULT '{}'::text[] NOT NULL,
	"storage_permitted" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evidence_record_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "evidence_url_not_blank" CHECK (length(trim("evidence_record"."url")) > 0),
	CONSTRAINT "evidence_confidence_range" CHECK ("evidence_record"."confidence_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "evidence_excerpt_not_blank" CHECK (length(trim("evidence_record"."excerpt")) > 0),
	CONSTRAINT "evidence_excerpt_within_cap" CHECK (length("evidence_record"."excerpt") <= 4000),
	CONSTRAINT "evidence_field_name_not_blank" CHECK (length(trim("evidence_record"."field_name")) > 0),
	CONSTRAINT "evidence_expiry_after_retrieval" CHECK ("evidence_record"."expires_at" IS NULL OR "evidence_record"."expires_at" > "evidence_record"."retrieved_at"),
	CONSTRAINT "evidence_unstorageable_must_expire" CHECK ("evidence_record"."storage_permitted" OR "evidence_record"."expires_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "business_contact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text,
	"data_status" "data_status" DEFAULT 'unknown' NOT NULL,
	"evidence_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_contact_kind_allowed" CHECK ("business_contact"."kind" IN ('email', 'phone', 'address', 'social', 'website')),
	CONSTRAINT "business_contact_confirmed_needs_evidence" CHECK ("business_contact"."data_status" <> 'confirmed' OR "business_contact"."evidence_id" IS NOT NULL),
	CONSTRAINT "business_contact_absent_has_no_value" CHECK ("business_contact"."data_status" NOT IN ('not_found', 'unknown') OR "business_contact"."value" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "business_entity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"parent_id" uuid,
	"website_url" text,
	"domain_key" text,
	"domain_status" "data_status" DEFAULT 'unknown' NOT NULL,
	"domain_evidence_id" uuid,
	"country" text,
	"city" text,
	"needs_review" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_entity_display_name_not_blank" CHECK (length(trim("business_entity"."display_name")) > 0),
	CONSTRAINT "business_entity_normalized_name_not_blank" CHECK (length(trim("business_entity"."normalized_name")) > 0),
	CONSTRAINT "business_entity_confirmed_domain_needs_evidence" CHECK ("business_entity"."domain_status" <> 'confirmed' OR "business_entity"."domain_evidence_id" IS NOT NULL),
	CONSTRAINT "business_entity_absent_domain_has_no_value" CHECK ("business_entity"."domain_status" NOT IN ('not_found', 'unknown') OR ("business_entity"."website_url" IS NULL AND "business_entity"."domain_key" IS NULL AND "business_entity"."domain_evidence_id" IS NULL)),
	CONSTRAINT "business_entity_inferred_domain_uncited" CHECK ("business_entity"."domain_status" NOT IN ('estimated', 'inferred') OR "business_entity"."domain_evidence_id" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_actor_user_id_app_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_invited_by_user_id_app_user_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace" ADD CONSTRAINT "workspace_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "evidence_record" ADD CONSTRAINT "evidence_record_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "business_contact" ADD CONSTRAINT "business_contact_entity_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."business_entity"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_contact" ADD CONSTRAINT "business_contact_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "business_contact" ADD CONSTRAINT "business_contact_evidence_fk" FOREIGN KEY ("workspace_id","evidence_id") REFERENCES "public"."evidence_record"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_entity" ADD CONSTRAINT "business_entity_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "business_entity" ADD CONSTRAINT "business_entity_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."business_entity"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_entity" ADD CONSTRAINT "business_entity_domain_evidence_fk" FOREIGN KEY ("workspace_id","domain_evidence_id") REFERENCES "public"."evidence_record"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_user_identity_subject_unique" ON "app_user" USING btree ("identity_subject");--> statement-breakpoint
CREATE UNIQUE INDEX "app_user_email_unique" ON "app_user" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "audit_event_scope_time_idx" ON "audit_event" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_event_actor_idx" ON "audit_event" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_event_target_idx" ON "audit_event" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invitation_token_hash_unique" ON "invitation" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "invitation_pending_by_email" ON "invitation" USING btree ("organization_id",lower("email"));--> statement-breakpoint
CREATE INDEX "invitation_workspace_idx" ON "invitation" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_one_per_user_and_organization" ON "membership" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "membership_user_idx" ON "membership" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_slug_unique" ON "organization" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_slug_within_organization" ON "workspace" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "workspace_organization_idx" ON "workspace" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_one_default_per_organization" ON "workspace" USING btree ("organization_id") WHERE "workspace"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_unique" ON "workspace_member" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "workspace_member_user_idx" ON "workspace_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "evidence_scope_idx" ON "evidence_record" USING btree ("workspace_id","field_name");--> statement-breakpoint
CREATE INDEX "evidence_domain_idx" ON "evidence_record" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "evidence_expiry_idx" ON "evidence_record" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "business_contact_entity_idx" ON "business_contact" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX "business_contact_scope_idx" ON "business_contact" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE INDEX "business_entity_scope_idx" ON "business_entity" USING btree ("workspace_id","normalized_name");--> statement-breakpoint
CREATE INDEX "business_entity_domain_idx" ON "business_entity" USING btree ("domain_key");--> statement-breakpoint
CREATE INDEX "business_entity_review_idx" ON "business_entity" USING btree ("workspace_id","needs_review");--> statement-breakpoint
CREATE UNIQUE INDEX "business_entity_domain_within_workspace" ON "business_entity" USING btree ("workspace_id","domain_key") WHERE "business_entity"."domain_key" IS NOT NULL;