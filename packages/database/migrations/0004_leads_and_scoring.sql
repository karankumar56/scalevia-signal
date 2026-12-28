CREATE TYPE "public"."lead_origin" AS ENUM('research', 'manual', 'import');--> statement-breakpoint
CREATE TYPE "public"."lead_status" AS ENUM('discovered', 'researching', 'needs_verification', 'qualified', 'priority', 'nurture', 'disqualified', 'duplicate', 'contacted', 'converted');--> statement-breakpoint
CREATE TYPE "public"."score_dimension" AS ENUM('icp_fit', 'evidence_confidence', 'opportunity', 'contactability');--> statement-breakpoint
CREATE TABLE "lead" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"campaign_id" uuid,
	"created_by_job_id" uuid,
	"origin" "lead_origin" DEFAULT 'research' NOT NULL,
	"status" "lead_status" DEFAULT 'discovered' NOT NULL,
	"added_by_user_id" uuid,
	"score_version_id" uuid,
	"duplicate_of_lead_id" uuid,
	"decided_by_user_id" uuid,
	"decision_reason" text,
	"decided_at" timestamp with time zone,
	"first_contacted_at" timestamp with time zone,
	"converted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "lead_research_origin_needs_campaign" CHECK ("lead"."origin" <> 'research' OR "lead"."campaign_id" IS NOT NULL),
	CONSTRAINT "lead_research_origin_needs_job" CHECK ("lead"."origin" <> 'research' OR "lead"."created_by_job_id" IS NOT NULL),
	CONSTRAINT "lead_non_research_origin_has_author" CHECK ("lead"."origin" = 'research' OR "lead"."added_by_user_id" IS NOT NULL),
	CONSTRAINT "lead_ranked_status_needs_score" CHECK ("lead"."status" NOT IN ('qualified', 'priority', 'nurture', 'contacted', 'converted') OR "lead"."score_version_id" IS NOT NULL),
	CONSTRAINT "lead_disqualified_explained" CHECK ("lead"."status" <> 'disqualified' OR coalesce(length(trim("lead"."decision_reason")), 0) > 0),
	CONSTRAINT "lead_duplicate_names_survivor" CHECK ("lead"."status" <> 'duplicate' OR "lead"."duplicate_of_lead_id" IS NOT NULL),
	CONSTRAINT "lead_duplicate_not_self" CHECK ("lead"."duplicate_of_lead_id" IS NULL OR "lead"."duplicate_of_lead_id" <> "lead"."id"),
	CONSTRAINT "lead_decision_stamped" CHECK ("lead"."status" NOT IN ('disqualified', 'duplicate') OR "lead"."decided_at" IS NOT NULL),
	CONSTRAINT "lead_decision_attributed" CHECK ("lead"."status" NOT IN ('disqualified', 'duplicate') OR ("lead"."decided_by_user_id" IS NOT NULL OR "lead"."created_by_job_id" IS NOT NULL)),
	CONSTRAINT "lead_decision_reason_within_cap" CHECK ("lead"."decision_reason" IS NULL OR length("lead"."decision_reason") <= 4000),
	CONSTRAINT "lead_decided_after_creation" CHECK ("lead"."decided_at" IS NULL OR "lead"."decided_at" >= "lead"."created_at" - interval '60 seconds'),
	CONSTRAINT "lead_contacted_needs_time" CHECK ("lead"."status" <> 'contacted' OR "lead"."first_contacted_at" IS NOT NULL),
	CONSTRAINT "lead_converted_needs_contact_and_time" CHECK ("lead"."status" <> 'converted' OR ("lead"."first_contacted_at" IS NOT NULL AND "lead"."converted_at" IS NOT NULL)),
	CONSTRAINT "lead_converted_after_contact" CHECK ("lead"."converted_at" IS NULL OR "lead"."first_contacted_at" IS NULL OR "lead"."converted_at" >= "lead"."first_contacted_at" - interval '60 seconds'),
	CONSTRAINT "lead_contacted_after_creation" CHECK ("lead"."first_contacted_at" IS NULL OR "lead"."first_contacted_at" >= "lead"."created_at" - interval '60 seconds')
);
--> statement-breakpoint
CREATE TABLE "lead_score_dimension" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"score_version_id" uuid NOT NULL,
	"dimension" "score_dimension" NOT NULL,
	"value_tenths" integer,
	CONSTRAINT "lead_score_dimension_value_within_range" CHECK ("lead_score_dimension"."value_tenths" IS NULL OR "lead_score_dimension"."value_tenths" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "lead_score_reason" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"score_version_id" uuid NOT NULL,
	"dimension" "score_dimension",
	"factor" text NOT NULL,
	"contribution_tenths" integer NOT NULL,
	"detail" text NOT NULL,
	"evidence_id" uuid,
	"position" integer NOT NULL,
	CONSTRAINT "lead_score_reason_factor_not_blank" CHECK (coalesce(length(trim("lead_score_reason"."factor")), 0) > 0),
	CONSTRAINT "lead_score_reason_factor_within_cap" CHECK (length("lead_score_reason"."factor") <= 100),
	CONSTRAINT "lead_score_reason_detail_not_blank" CHECK (coalesce(length(trim("lead_score_reason"."detail")), 0) > 0),
	CONSTRAINT "lead_score_reason_detail_within_cap" CHECK (length("lead_score_reason"."detail") <= 2000),
	CONSTRAINT "lead_score_reason_contribution_within_range" CHECK ("lead_score_reason"."contribution_tenths" BETWEEN -1000 AND 1000),
	CONSTRAINT "lead_score_reason_position_non_negative" CHECK ("lead_score_reason"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lead_score_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"algorithm_version" text NOT NULL,
	"weight_icp_fit_bps" integer NOT NULL,
	"weight_evidence_confidence_bps" integer NOT NULL,
	"weight_opportunity_bps" integer NOT NULL,
	"weight_contactability_bps" integer NOT NULL,
	"value_tenths" integer,
	"display_value" integer,
	"coverage_bps" integer NOT NULL,
	"min_coverage_bps" integer NOT NULL,
	"threshold" integer NOT NULL,
	"threshold_met" boolean,
	"not_rankable_reason" text,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_score_version_workspace_id_pair" UNIQUE("workspace_id","id"),
	CONSTRAINT "lead_score_algorithm_not_blank" CHECK (coalesce(length(trim("lead_score_version"."algorithm_version")), 0) > 0),
	CONSTRAINT "lead_score_algorithm_within_cap" CHECK (length("lead_score_version"."algorithm_version") <= 100),
	CONSTRAINT "lead_score_weights_sum_to_whole" CHECK ("lead_score_version"."weight_icp_fit_bps" + "lead_score_version"."weight_evidence_confidence_bps" + "lead_score_version"."weight_opportunity_bps" + "lead_score_version"."weight_contactability_bps" between 9980 and 10020),
	CONSTRAINT "lead_score_weights_within_range" CHECK ("lead_score_version"."weight_icp_fit_bps" BETWEEN 0 AND 10000 AND "lead_score_version"."weight_evidence_confidence_bps" BETWEEN 0 AND 10000 AND "lead_score_version"."weight_opportunity_bps" BETWEEN 0 AND 10000 AND "lead_score_version"."weight_contactability_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "lead_score_value_within_range" CHECK ("lead_score_version"."value_tenths" IS NULL OR "lead_score_version"."value_tenths" BETWEEN 0 AND 1000),
	CONSTRAINT "lead_score_display_within_range" CHECK ("lead_score_version"."display_value" IS NULL OR "lead_score_version"."display_value" BETWEEN 0 AND 100),
	CONSTRAINT "lead_score_display_pairing" CHECK (("lead_score_version"."value_tenths" IS NULL) = ("lead_score_version"."display_value" IS NULL)),
	CONSTRAINT "lead_score_display_matches_value" CHECK ("lead_score_version"."value_tenths" IS NULL OR "lead_score_version"."display_value" = cast(round("lead_score_version"."value_tenths" / 10.0) as integer)),
	CONSTRAINT "lead_score_coverage_within_range" CHECK ("lead_score_version"."coverage_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "lead_score_min_coverage_within_range" CHECK ("lead_score_version"."min_coverage_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "lead_score_threshold_within_range" CHECK ("lead_score_version"."threshold" BETWEEN 0 AND 100),
	CONSTRAINT "lead_score_below_coverage_floor_unranked" CHECK ("lead_score_version"."coverage_bps" >= "lead_score_version"."min_coverage_bps" OR "lead_score_version"."value_tenths" IS NULL),
	CONSTRAINT "lead_score_threshold_met_pairing" CHECK (("lead_score_version"."value_tenths" IS NULL) = ("lead_score_version"."threshold_met" IS NULL)),
	CONSTRAINT "lead_score_threshold_met_matches_value" CHECK ("lead_score_version"."value_tenths" IS NULL OR "lead_score_version"."threshold_met" = ("lead_score_version"."value_tenths" >= "lead_score_version"."threshold" * 10)),
	CONSTRAINT "lead_score_unrankable_explained" CHECK ("lead_score_version"."value_tenths" IS NOT NULL OR coalesce(length(trim("lead_score_version"."not_rankable_reason")), 0) > 0),
	CONSTRAINT "lead_score_unrankable_reason_within_cap" CHECK ("lead_score_version"."not_rankable_reason" IS NULL OR length("lead_score_version"."not_rankable_reason") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "business_contact" DROP CONSTRAINT "business_contact_entity_fk";
--> statement-breakpoint
-- Moved above the foreign keys by hand. `business_entity` already existed, so Drizzle emitted its new
-- pair constraint last — after the statements that reference it — and PostgreSQL needs the referenced
-- unique key to exist before `ADD CONSTRAINT … REFERENCES`. Nothing else in this file is reordered.
ALTER TABLE "business_entity" ADD CONSTRAINT "business_entity_workspace_id_pair" UNIQUE("workspace_id","id");
--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_entity_fk" FOREIGN KEY ("workspace_id","entity_id") REFERENCES "public"."business_entity"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_campaign_fk" FOREIGN KEY ("workspace_id","campaign_id") REFERENCES "public"."research_campaign"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_created_by_job_fk" FOREIGN KEY ("workspace_id","created_by_job_id") REFERENCES "public"."research_job"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_added_by_user_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_decided_by_user_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."app_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_duplicate_of_lead_fk" FOREIGN KEY ("workspace_id","duplicate_of_lead_id") REFERENCES "public"."lead"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead" ADD CONSTRAINT "lead_score_version_fk" FOREIGN KEY ("workspace_id","score_version_id") REFERENCES "public"."lead_score_version"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_score_dimension" ADD CONSTRAINT "lead_score_dimension_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lead_score_dimension" ADD CONSTRAINT "lead_score_dimension_version_fk" FOREIGN KEY ("workspace_id","score_version_id") REFERENCES "public"."lead_score_version"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_score_reason" ADD CONSTRAINT "lead_score_reason_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lead_score_reason" ADD CONSTRAINT "lead_score_reason_version_fk" FOREIGN KEY ("workspace_id","score_version_id") REFERENCES "public"."lead_score_version"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_score_reason" ADD CONSTRAINT "lead_score_reason_evidence_fk" FOREIGN KEY ("workspace_id","evidence_id") REFERENCES "public"."evidence_record"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_score_version" ADD CONSTRAINT "lead_score_version_scope_fk" FOREIGN KEY ("organization_id","workspace_id") REFERENCES "public"."workspace"("organization_id","id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "lead_score_version" ADD CONSTRAINT "lead_score_version_lead_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."lead"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lead_entity_within_campaign" ON "lead" USING btree ("workspace_id","campaign_id","entity_id") WHERE "lead"."campaign_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "lead_entity_without_campaign" ON "lead" USING btree ("workspace_id","entity_id") WHERE "lead"."campaign_id" IS NULL;--> statement-breakpoint
CREATE INDEX "lead_scope_status_idx" ON "lead" USING btree ("workspace_id","status","created_at");--> statement-breakpoint
CREATE INDEX "lead_entity_idx" ON "lead" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX "lead_campaign_idx" ON "lead" USING btree ("campaign_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lead_score_dimension_once_per_version" ON "lead_score_dimension" USING btree ("score_version_id","dimension");--> statement-breakpoint
CREATE INDEX "lead_score_dimension_version_idx" ON "lead_score_dimension" USING btree ("score_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lead_score_reason_position_once" ON "lead_score_reason" USING btree ("score_version_id","position");--> statement-breakpoint
CREATE INDEX "lead_score_reason_dimension_idx" ON "lead_score_reason" USING btree ("score_version_id","dimension");--> statement-breakpoint
CREATE INDEX "lead_score_version_lead_idx" ON "lead_score_version" USING btree ("lead_id","computed_at");--> statement-breakpoint
CREATE INDEX "lead_score_version_scope_idx" ON "lead_score_version" USING btree ("workspace_id","computed_at");--> statement-breakpoint
ALTER TABLE "business_contact" ADD CONSTRAINT "business_contact_entity_fk" FOREIGN KEY ("workspace_id","entity_id") REFERENCES "public"."business_entity"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
