CREATE TYPE "public"."crm_stage_kind" AS ENUM('open', 'won', 'lost');--> statement-breakpoint
CREATE TABLE "crm_deal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"amount_minor_units" integer,
	"currency" text,
	"opened_by_user_id" uuid NOT NULL,
	"won_at" timestamp with time zone,
	"lost_at" timestamp with time zone,
	"loss_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_deal_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "crm_deal_amount_pairing" CHECK (("crm_deal"."amount_minor_units" IS NULL) = ("crm_deal"."currency" IS NULL)),
	CONSTRAINT "crm_deal_amount_non_negative" CHECK ("crm_deal"."amount_minor_units" IS NULL OR "crm_deal"."amount_minor_units" >= 0),
	CONSTRAINT "crm_deal_currency_iso" CHECK ("crm_deal"."currency" IS NULL OR "crm_deal"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "crm_deal_outcome_exclusive" CHECK ("crm_deal"."won_at" IS NULL OR "crm_deal"."lost_at" IS NULL),
	CONSTRAINT "crm_deal_lost_explained" CHECK ("crm_deal"."lost_at" IS NULL OR coalesce(length(trim("crm_deal"."loss_reason")), 0) > 0),
	CONSTRAINT "crm_deal_loss_reason_within_cap" CHECK ("crm_deal"."loss_reason" IS NULL OR length("crm_deal"."loss_reason") <= 4000),
	CONSTRAINT "crm_deal_won_after_creation" CHECK ("crm_deal"."won_at" IS NULL OR "crm_deal"."won_at" >= "crm_deal"."created_at" - interval '60 seconds'),
	CONSTRAINT "crm_deal_lost_after_creation" CHECK ("crm_deal"."lost_at" IS NULL OR "crm_deal"."lost_at" >= "crm_deal"."created_at" - interval '60 seconds'),
	CONSTRAINT "crm_deal_reason_needs_outcome" CHECK ("crm_deal"."loss_reason" IS NULL OR "crm_deal"."lost_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "crm_pipeline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "crm_pipeline_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "crm_pipeline_name_not_blank" CHECK (coalesce(length(trim("crm_pipeline"."name")), 0) > 0),
	CONSTRAINT "crm_pipeline_name_within_cap" CHECK (length("crm_pipeline"."name") <= 120),
	CONSTRAINT "crm_pipeline_description_within_cap" CHECK ("crm_pipeline"."description" IS NULL OR length("crm_pipeline"."description") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "crm_stage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "crm_stage_kind" DEFAULT 'open' NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_stage_workspace_pipeline_id_key" UNIQUE("workspace_id","pipeline_id","id"),
	CONSTRAINT "crm_stage_name_not_blank" CHECK (coalesce(length(trim("crm_stage"."name")), 0) > 0),
	CONSTRAINT "crm_stage_name_within_cap" CHECK (length("crm_stage"."name") <= 120),
	CONSTRAINT "crm_stage_position_non_negative" CHECK ("crm_stage"."position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "crm_deal" ADD CONSTRAINT "crm_deal_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "crm_deal" ADD CONSTRAINT "crm_deal_lead_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."lead"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_deal" ADD CONSTRAINT "crm_deal_stage_fk" FOREIGN KEY ("workspace_id","pipeline_id","stage_id") REFERENCES "public"."crm_stage"("workspace_id","pipeline_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_deal" ADD CONSTRAINT "crm_deal_pipeline_fk" FOREIGN KEY ("workspace_id","pipeline_id") REFERENCES "public"."crm_pipeline"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_deal" ADD CONSTRAINT "crm_deal_opened_by_user_fk" FOREIGN KEY ("opened_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_pipeline" ADD CONSTRAINT "crm_pipeline_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "crm_stage" ADD CONSTRAINT "crm_stage_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "crm_stage" ADD CONSTRAINT "crm_stage_pipeline_fk" FOREIGN KEY ("workspace_id","pipeline_id") REFERENCES "public"."crm_pipeline"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "crm_deal_one_open_per_lead_within_pipeline" ON "crm_deal" USING btree ("workspace_id","pipeline_id","lead_id") WHERE "crm_deal"."won_at" IS NULL AND "crm_deal"."lost_at" IS NULL;--> statement-breakpoint
CREATE INDEX "crm_deal_pipeline_open_idx" ON "crm_deal" USING btree ("workspace_id","pipeline_id","stage_id") WHERE "crm_deal"."won_at" IS NULL AND "crm_deal"."lost_at" IS NULL;--> statement-breakpoint
CREATE INDEX "crm_deal_stage_idx" ON "crm_deal" USING btree ("stage_id");--> statement-breakpoint
CREATE INDEX "crm_deal_lead_idx" ON "crm_deal" USING btree ("lead_id");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_pipeline_name_within_workspace" ON "crm_pipeline" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "crm_pipeline_one_default_per_workspace" ON "crm_pipeline" USING btree ("workspace_id") WHERE "crm_pipeline"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "crm_stage_position_within_pipeline" ON "crm_stage" USING btree ("workspace_id","pipeline_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_stage_name_within_pipeline" ON "crm_stage" USING btree ("workspace_id","pipeline_id",lower("name"));--> statement-breakpoint
CREATE INDEX "crm_stage_pipeline_position_idx" ON "crm_stage" USING btree ("pipeline_id","position");