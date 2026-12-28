CREATE TYPE "public"."campaign_status" AS ENUM('draft', 'awaiting_approval', 'approved', 'running', 'paused', 'completed', 'cancelled', 'failed', 'budget_exhausted');--> statement-breakpoint
CREATE TYPE "public"."job_stage" AS ENUM('plan', 'discover', 'resolve', 'investigate', 'verify', 'qualify');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."query_run_status" AS ENUM('executed', 'refused', 'failed');--> statement-breakpoint
CREATE TYPE "public"."research_depth" AS ENUM('quick', 'standard', 'deep', 'comprehensive');--> statement-breakpoint
CREATE TABLE "research_campaign" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" "campaign_status" DEFAULT 'draft' NOT NULL,
	"requested_count" integer NOT NULL,
	"qualified_count" integer DEFAULT 0 NOT NULL,
	"budget_currency" text NOT NULL,
	"budget_cap_minor_units" integer NOT NULL,
	"spent_minor_units" integer DEFAULT 0 NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_user_id" uuid,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"shortfall_reason" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_campaign_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "campaign_name_not_blank" CHECK (length(trim("research_campaign"."name")) > 0),
	CONSTRAINT "campaign_name_within_cap" CHECK (length("research_campaign"."name") <= 200),
	CONSTRAINT "campaign_requested_count_positive" CHECK ("research_campaign"."requested_count" > 0),
	CONSTRAINT "campaign_qualified_count_non_negative" CHECK ("research_campaign"."qualified_count" >= 0),
	CONSTRAINT "campaign_budget_currency_iso" CHECK ("research_campaign"."budget_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "campaign_budget_cap_positive" CHECK ("research_campaign"."budget_cap_minor_units" > 0),
	CONSTRAINT "campaign_spent_non_negative" CHECK ("research_campaign"."spent_minor_units" >= 0),
	CONSTRAINT "campaign_spent_within_budget" CHECK ("research_campaign"."spent_minor_units" <= "research_campaign"."budget_cap_minor_units"),
	CONSTRAINT "campaign_approval_attributed" CHECK (("research_campaign"."approved_at" IS NOT NULL) = ("research_campaign"."approved_by_user_id" IS NOT NULL)),
	CONSTRAINT "campaign_executing_states_require_approval" CHECK ("research_campaign"."status" NOT IN ('running', 'paused', 'completed', 'budget_exhausted') OR "research_campaign"."approved_at" IS NOT NULL),
	CONSTRAINT "campaign_spend_requires_approval" CHECK ("research_campaign"."spent_minor_units" = 0 OR "research_campaign"."approved_at" IS NOT NULL),
	CONSTRAINT "campaign_approved_before_start" CHECK ("research_campaign"."approved_at" IS NULL OR "research_campaign"."started_at" IS NULL OR "research_campaign"."started_at" >= "research_campaign"."approved_at" - interval '60 seconds'),
	CONSTRAINT "campaign_completion_matches_end_date" CHECK (("research_campaign"."status" IN ('completed', 'cancelled')) = ("research_campaign"."completed_at" IS NOT NULL)),
	CONSTRAINT "campaign_started_after_creation" CHECK ("research_campaign"."started_at" IS NULL OR "research_campaign"."started_at" >= "research_campaign"."created_at" - interval '60 seconds'),
	CONSTRAINT "campaign_shortfall_explained" CHECK ("research_campaign"."status" <> 'completed' OR "research_campaign"."qualified_count" >= "research_campaign"."requested_count" OR coalesce(length(trim("research_campaign"."shortfall_reason")), 0) > 0),
	CONSTRAINT "campaign_shortfall_within_cap" CHECK ("research_campaign"."shortfall_reason" IS NULL OR length("research_campaign"."shortfall_reason") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "research_plan_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"summary" text NOT NULL,
	"depth" "research_depth" NOT NULL,
	"search_queries" text[] DEFAULT '{}'::text[] NOT NULL,
	"known_limitations" text[] DEFAULT '{}'::text[] NOT NULL,
	"max_companies" integer NOT NULL,
	"max_pages" integer NOT NULL,
	"max_iterations" integer NOT NULL,
	"estimated_currency" text NOT NULL,
	"estimated_low_minor_units" integer NOT NULL,
	"estimated_cap_minor_units" integer NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_plan_version_positive" CHECK ("research_plan_version"."version" > 0),
	CONSTRAINT "research_plan_summary_not_blank" CHECK (length(trim("research_plan_version"."summary")) > 0),
	CONSTRAINT "research_plan_summary_within_cap" CHECK (length("research_plan_version"."summary") <= 8000),
	CONSTRAINT "research_plan_has_queries" CHECK (coalesce(array_length("research_plan_version"."search_queries", 1), 0) > 0),
	CONSTRAINT "research_plan_no_blank_query" CHECK (array_position("research_plan_version"."search_queries", '') IS NULL),
	CONSTRAINT "research_plan_query_count_within_limit" CHECK (coalesce(array_length("research_plan_version"."search_queries", 1), 0) <= 50),
	CONSTRAINT "research_plan_max_companies_positive" CHECK ("research_plan_version"."max_companies" > 0),
	CONSTRAINT "research_plan_max_pages_positive" CHECK ("research_plan_version"."max_pages" > 0),
	CONSTRAINT "research_plan_iterations_capped" CHECK ("research_plan_version"."max_iterations" BETWEEN 1 AND 5),
	CONSTRAINT "research_plan_estimate_currency_iso" CHECK ("research_plan_version"."estimated_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "research_plan_estimate_non_negative" CHECK ("research_plan_version"."estimated_low_minor_units" >= 0 AND "research_plan_version"."estimated_cap_minor_units" >= 0),
	CONSTRAINT "research_plan_estimate_ordered" CHECK ("research_plan_version"."estimated_low_minor_units" <= "research_plan_version"."estimated_cap_minor_units"),
	CONSTRAINT "research_plan_approval_attributed" CHECK (("research_plan_version"."approved_at" IS NOT NULL) = ("research_plan_version"."approved_by_user_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "research_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"stage" "job_stage" NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text NOT NULL,
	"processed" integer DEFAULT 0 NOT NULL,
	"total" integer,
	"message" text DEFAULT '' NOT NULL,
	"error" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "research_job_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "research_job_attempt_positive" CHECK ("research_job"."attempt" >= 1),
	CONSTRAINT "research_job_idempotency_key_not_blank" CHECK (length(trim("research_job"."idempotency_key")) > 0),
	CONSTRAINT "research_job_message_within_cap" CHECK (length("research_job"."message") <= 500),
	CONSTRAINT "research_job_error_within_cap" CHECK ("research_job"."error" IS NULL OR length("research_job"."error") <= 2000),
	CONSTRAINT "research_job_processed_non_negative" CHECK ("research_job"."processed" >= 0),
	CONSTRAINT "research_job_total_non_negative" CHECK ("research_job"."total" IS NULL OR "research_job"."total" >= 0),
	CONSTRAINT "research_job_processed_within_total" CHECK ("research_job"."total" IS NULL OR "research_job"."processed" <= "research_job"."total"),
	CONSTRAINT "research_job_finished_matches_state" CHECK (("research_job"."status" IN ('succeeded', 'partial', 'failed', 'cancelled')) = ("research_job"."finished_at" IS NOT NULL)),
	CONSTRAINT "research_job_started_when_not_queued" CHECK ("research_job"."status" = 'queued' OR "research_job"."started_at" IS NOT NULL),
	CONSTRAINT "research_job_incomplete_explained" CHECK ("research_job"."status" NOT IN ('failed', 'partial') OR coalesce(length(trim("research_job"."error")), 0) > 0),
	CONSTRAINT "research_job_finished_after_start" CHECK ("research_job"."finished_at" IS NULL OR "research_job"."started_at" IS NULL OR "research_job"."finished_at" >= "research_job"."started_at" - interval '60 seconds'),
	CONSTRAINT "research_job_queued_before_start" CHECK ("research_job"."started_at" IS NULL OR "research_job"."started_at" >= "research_job"."queued_at" - interval '60 seconds')
);
--> statement-breakpoint
CREATE TABLE "source_query_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"connector_id" text NOT NULL,
	"query_text" text NOT NULL,
	"status" "query_run_status" NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"results_count" integer,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_run_connector_not_blank" CHECK (length(trim("source_query_run"."connector_id")) > 0),
	CONSTRAINT "query_run_text_not_blank" CHECK (length(trim("source_query_run"."query_text")) > 0),
	CONSTRAINT "query_run_text_within_cap" CHECK (length("source_query_run"."query_text") <= 500),
	CONSTRAINT "query_run_results_non_negative" CHECK ("source_query_run"."results_count" IS NULL OR "source_query_run"."results_count" >= 0),
	CONSTRAINT "query_run_executed_has_count" CHECK ("source_query_run"."status" <> 'executed' OR "source_query_run"."results_count" IS NOT NULL),
	CONSTRAINT "query_run_unexecuted_has_no_count" CHECK ("source_query_run"."status" = 'executed' OR "source_query_run"."results_count" IS NULL),
	CONSTRAINT "query_run_refusal_explained" CHECK ("source_query_run"."status" = 'executed' OR coalesce(length(trim("source_query_run"."reason")), 0) > 0),
	CONSTRAINT "query_run_reason_within_cap" CHECK ("source_query_run"."reason" IS NULL OR length("source_query_run"."reason") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "research_campaign" ADD CONSTRAINT "research_campaign_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "research_campaign" ADD CONSTRAINT "research_campaign_approver_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_plan_version" ADD CONSTRAINT "research_plan_version_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "research_plan_version" ADD CONSTRAINT "research_plan_version_campaign_fk" FOREIGN KEY ("workspace_id","campaign_id") REFERENCES "public"."research_campaign"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_plan_version" ADD CONSTRAINT "research_plan_version_approver_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_job" ADD CONSTRAINT "research_job_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "research_job" ADD CONSTRAINT "research_job_campaign_fk" FOREIGN KEY ("workspace_id","campaign_id") REFERENCES "public"."research_campaign"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_query_run" ADD CONSTRAINT "source_query_run_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "source_query_run" ADD CONSTRAINT "source_query_run_campaign_fk" FOREIGN KEY ("workspace_id","campaign_id") REFERENCES "public"."research_campaign"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_query_run" ADD CONSTRAINT "source_query_run_job_fk" FOREIGN KEY ("workspace_id","job_id") REFERENCES "public"."research_job"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "research_campaign_scope_status_idx" ON "research_campaign" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "research_plan_version_within_campaign" ON "research_plan_version" USING btree ("campaign_id","version");--> statement-breakpoint
CREATE INDEX "research_plan_version_scope_idx" ON "research_plan_version" USING btree ("workspace_id","campaign_id");--> statement-breakpoint
CREATE UNIQUE INDEX "research_job_idempotency_within_campaign" ON "research_job" USING btree ("workspace_id","campaign_id","idempotency_key","attempt");--> statement-breakpoint
CREATE INDEX "research_job_scope_status_idx" ON "research_job" USING btree ("workspace_id","status","queued_at");--> statement-breakpoint
CREATE INDEX "research_job_campaign_stage_idx" ON "research_job" USING btree ("campaign_id","stage");--> statement-breakpoint
CREATE INDEX "source_query_run_campaign_idx" ON "source_query_run" USING btree ("campaign_id","attempted_at");--> statement-breakpoint
CREATE INDEX "source_query_run_connector_idx" ON "source_query_run" USING btree ("workspace_id","connector_id","attempted_at");