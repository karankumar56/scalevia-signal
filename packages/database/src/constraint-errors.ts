/**
 * Turning a PostgreSQL rejection into something a caller can act on.
 *
 * The constraints in `./schema` are the authority on what may be stored — that is deliberate, because a
 * rule enforced only in TypeScript is a rule every future caller can forget. What this file adds is the
 * other half: a rejected write has to arrive as a *named rule* rather than a driver error, so the API can
 * answer "a confirmed fact needs evidence behind it" instead of a 500 about `business_entity_...`.
 *
 * Which fields the server reports was measured against the live database rather than assumed:
 * `23514`, `23505` and `23503` name the constraint; `23502` names a column and no constraint at all, and
 * NOT NULL does not appear in `pg_constraint` as a check row on PostgreSQL 17, so it can only be
 * classified from the column. `42501` carries neither — and it is what a cross-tenant write gets, because
 * the row-level security policy fires before the composite foreign key is ever consulted.
 *
 * The messages here are developer-facing. They never quote the submitted values: an excerpt or a contact
 * address is exactly the personal data the logging rules in docs/security.md forbid repeating.
 */

/** What the database refused, in one stable token. Add to the maps below when a constraint is added. */
export type ConstraintReason =
  // The evidence spine.
  | "evidence_url_blank"
  | "evidence_field_name_blank"
  | "evidence_excerpt_blank"
  | "evidence_excerpt_too_long"
  | "evidence_confidence_out_of_range"
  | "evidence_expiry_not_after_retrieval"
  | "evidence_kept_without_deletion_date"
  // A claim and its support must agree, in both directions.
  | "confirmed_claim_needs_evidence"
  | "absent_claim_keeps_a_value"
  | "guessed_claim_carries_a_citation"
  | "contact_kind_not_allowed"
  | "company_name_blank"
  // Uniqueness inside a tenant.
  | "duplicate_domain_in_workspace"
  | "duplicate_slug_in_organization"
  | "duplicate_default_workspace"
  | "duplicate_row"
  // Cross-tenant and policy refusals.
  | "tenant_scope_mismatch"
  | "evidence_from_another_workspace"
  | "parent_company_missing"
  | "company_missing"
  | "campaign_missing"
  | "job_missing"
  | "approver_missing"
  // Campaign budget and approval, which are the specification's spend controls.
  | "campaign_name_blank"
  | "target_count_not_positive"
  | "negative_count"
  | "currency_not_iso"
  | "budget_cap_not_positive"
  | "budget_exceeded"
  | "approval_unattributed"
  | "spend_without_approval"
  | "started_before_approved"
  | "started_before_created"
  | "started_before_queued"
  | "completion_without_end_date"
  | "shortfall_unexplained"
  // A plan is what the user approved, so its shape is a rule rather than a preference.
  | "plan_summary_blank"
  | "plan_without_queries"
  | "blank_query_in_plan"
  | "too_many_queries"
  | "limit_not_positive"
  | "iteration_limit_exceeded"
  | "estimate_bounds_reversed"
  | "version_not_positive"
  | "duplicate_plan_version"
  // Job records, which are the only account of what a worker claims to have done.
  | "attempt_not_positive"
  | "idempotency_key_blank"
  | "duplicate_job_attempt"
  | "progress_exceeds_total"
  | "job_state_time_mismatch"
  | "job_not_started"
  | "failure_unexplained"
  | "finished_before_start"
  // The searched-or-not record.
  | "connector_id_blank"
  | "query_text_blank"
  | "missing_result_count"
  | "results_for_unexecuted_search"
  | "refusal_unexplained"
  // Leads: what a status owes, and who decided it.
  | "research_lead_without_campaign"
  | "research_lead_untraced"
  | "manual_lead_author_missing"
  | "ranked_lead_unscored"
  | "disqualification_unexplained"
  | "duplicate_without_survivor"
  | "duplicate_of_itself"
  | "decision_unattributed"
  | "decision_undated"
  | "decided_before_created"
  | "contact_undated"
  | "contacted_before_created"
  | "conversion_without_contact"
  | "converted_before_contact"
  | "duplicate_lead_in_campaign"
  | "duplicate_lead_in_workspace"
  // The CRM board: a stage that repeats, and a deal that owes its outcome.
  | "pipeline_name_blank"
  | "duplicate_pipeline_name"
  | "duplicate_default_pipeline"
  | "stage_name_blank"
  | "duplicate_stage_name"
  | "duplicate_stage_position"
  | "stage_position_negative"
  | "deal_value_incomplete"
  | "deal_amount_negative"
  | "deal_both_outcomes"
  | "deal_loss_unexplained"
  | "deal_reason_without_outcome"
  | "deal_closed_before_created"
  | "duplicate_open_deal_for_lead"
  // Scoring: the number has to agree with its own explanation.
  | "score_algorithm_blank"
  | "score_weights_incomplete"
  | "score_weight_out_of_range"
  | "score_value_out_of_range"
  | "score_display_mismatch"
  | "score_coverage_out_of_range"
  | "score_threshold_out_of_range"
  | "scored_below_coverage_floor"
  | "score_verdict_mismatch"
  | "unranked_lead_unexplained"
  | "duplicate_score_dimension"
  | "score_factor_blank"
  | "score_detail_blank"
  | "score_contribution_out_of_range"
  | "score_reason_position_negative"
  | "duplicate_reason_position"
  // Rows another table is required to point at, which may not be absent or belong to someone else.
  | "lead_missing"
  | "lead_author_missing"
  | "decision_author_missing"
  | "duplicate_survivor_missing"
  | "score_version_missing"
  | "pipeline_missing"
  | "stage_missing"
  | "deal_author_missing"
  // The audit trail: an entry has to name what happened and who did it.
  | "audit_action_blank"
  | "audit_actor_missing"
  /** A value longer than its column allows; the field names which one. */
  | "value_too_long"
  /**
   * A write the security rules refused. `42501` is also what a missing table grant reports, so this token
   * covers both: the caller's action is the same and the difference is a deployment fault, not a data rule.
   */
  | "write_refused_by_security_rules"
  | "required_field_missing"
  | "value_out_of_range"
  | "constraint_violation";

export type ConstraintProblem = {
  readonly reason: ConstraintReason;
  /** The request field to correct, when the failure names one. */
  readonly field?: string;
};

/**
 * Keyed by constraint name, because that is what PostgreSQL reports and what the schema files declare.
 * `classifiesEveryCheckConstraintOnTheWrittenTables` in the live suite fails if a check is added without
 * an entry here.
 */
const CHECK_CONSTRAINTS: Readonly<Record<string, ConstraintProblem>> = {
  evidence_url_not_blank: { reason: "evidence_url_blank", field: "url" },
  evidence_field_name_not_blank: { reason: "evidence_field_name_blank", field: "fieldName" },
  evidence_excerpt_not_blank: { reason: "evidence_excerpt_blank", field: "excerpt" },
  evidence_excerpt_within_cap: { reason: "evidence_excerpt_too_long", field: "excerpt" },
  evidence_confidence_range: { reason: "evidence_confidence_out_of_range", field: "confidenceBps" },
  evidence_expiry_after_retrieval: { reason: "evidence_expiry_not_after_retrieval", field: "expiresAt" },
  evidence_unstorageable_must_expire: { reason: "evidence_kept_without_deletion_date", field: "expiresAt" },
  business_entity_display_name_not_blank: { reason: "company_name_blank", field: "displayName" },
  business_entity_normalized_name_not_blank: { reason: "company_name_blank", field: "normalizedName" },
  business_entity_confirmed_domain_needs_evidence: {
    reason: "confirmed_claim_needs_evidence",
    field: "domainEvidenceId",
  },
  business_entity_absent_domain_has_no_value: { reason: "absent_claim_keeps_a_value", field: "domainStatus" },
  business_entity_inferred_domain_uncited: {
    reason: "guessed_claim_carries_a_citation",
    field: "domainEvidenceId",
  },
  business_contact_confirmed_needs_evidence: { reason: "confirmed_claim_needs_evidence", field: "evidenceId" },
  business_contact_absent_has_no_value: { reason: "absent_claim_keeps_a_value", field: "dataStatus" },
  business_contact_kind_allowed: { reason: "contact_kind_not_allowed", field: "kind" },

  // Campaign: the budget and approval controls. A caller that hits one of these is trying to start,
  // report or spend against a campaign that nobody authorised, so each names the field to fix.
  campaign_name_not_blank: { reason: "campaign_name_blank", field: "name" },
  campaign_name_within_cap: { reason: "value_too_long", field: "name" },
  campaign_requested_count_positive: { reason: "target_count_not_positive", field: "requestedCount" },
  campaign_qualified_count_non_negative: { reason: "negative_count", field: "qualifiedCount" },
  campaign_budget_currency_iso: { reason: "currency_not_iso", field: "budgetCurrency" },
  campaign_budget_cap_positive: { reason: "budget_cap_not_positive", field: "budgetCapMinorUnits" },
  campaign_spent_non_negative: { reason: "negative_count", field: "spentMinorUnits" },
  campaign_spent_within_budget: { reason: "budget_exceeded", field: "spentMinorUnits" },
  campaign_approval_attributed: { reason: "approval_unattributed", field: "approvedByUserId" },
  campaign_executing_states_require_approval: { reason: "spend_without_approval", field: "status" },
  campaign_spend_requires_approval: { reason: "spend_without_approval", field: "approvedAt" },
  campaign_approved_before_start: { reason: "started_before_approved", field: "startedAt" },
  campaign_completion_matches_end_date: { reason: "completion_without_end_date", field: "completedAt" },
  campaign_started_after_creation: { reason: "started_before_created", field: "startedAt" },
  campaign_shortfall_explained: { reason: "shortfall_unexplained", field: "shortfallReason" },
  campaign_shortfall_within_cap: { reason: "value_too_long", field: "shortfallReason" },

  // Plan versions.
  research_plan_version_positive: { reason: "version_not_positive", field: "version" },
  research_plan_summary_not_blank: { reason: "plan_summary_blank", field: "summary" },
  research_plan_summary_within_cap: { reason: "value_too_long", field: "summary" },
  research_plan_has_queries: { reason: "plan_without_queries", field: "searchQueries" },
  research_plan_no_blank_query: { reason: "blank_query_in_plan", field: "searchQueries" },
  research_plan_query_count_within_limit: { reason: "too_many_queries", field: "searchQueries" },
  research_plan_max_companies_positive: { reason: "limit_not_positive", field: "maxCompanies" },
  research_plan_max_pages_positive: { reason: "limit_not_positive", field: "maxPages" },
  research_plan_iterations_capped: { reason: "iteration_limit_exceeded", field: "maxIterations" },
  research_plan_estimate_currency_iso: { reason: "currency_not_iso", field: "estimatedCurrency" },
  research_plan_estimate_non_negative: { reason: "negative_count", field: "estimatedLowMinorUnits" },
  research_plan_estimate_ordered: { reason: "estimate_bounds_reversed", field: "estimatedCapMinorUnits" },
  research_plan_approval_attributed: { reason: "approval_unattributed", field: "approvedByUserId" },

  // Jobs.
  research_job_attempt_positive: { reason: "attempt_not_positive", field: "attempt" },
  research_job_idempotency_key_not_blank: { reason: "idempotency_key_blank", field: "idempotencyKey" },
  research_job_message_within_cap: { reason: "value_too_long", field: "message" },
  research_job_error_within_cap: { reason: "value_too_long", field: "error" },
  research_job_processed_non_negative: { reason: "negative_count", field: "processed" },
  research_job_total_non_negative: { reason: "negative_count", field: "total" },
  research_job_processed_within_total: { reason: "progress_exceeds_total", field: "processed" },
  research_job_finished_matches_state: { reason: "job_state_time_mismatch", field: "finishedAt" },
  research_job_started_when_not_queued: { reason: "job_not_started", field: "startedAt" },
  research_job_incomplete_explained: { reason: "failure_unexplained", field: "error" },
  research_job_finished_after_start: { reason: "finished_before_start", field: "finishedAt" },
  research_job_queued_before_start: { reason: "started_before_queued", field: "startedAt" },

  // What was actually sent to a source.
  query_run_connector_not_blank: { reason: "connector_id_blank", field: "connectorId" },
  query_run_text_not_blank: { reason: "query_text_blank", field: "queryText" },
  query_run_text_within_cap: { reason: "value_too_long", field: "queryText" },
  query_run_results_non_negative: { reason: "negative_count", field: "resultsCount" },
  query_run_executed_has_count: { reason: "missing_result_count", field: "resultsCount" },
  query_run_unexecuted_has_no_count: { reason: "results_for_unexecuted_search", field: "resultsCount" },
  query_run_refusal_explained: { reason: "refusal_unexplained", field: "reason" },
  query_run_reason_within_cap: { reason: "value_too_long", field: "reason" },

  // Leads. A status is a claim about work that happened, so each refusal names the field that would have
  // made the claim true. The timestamps are `at` because that is what the repository call is named for —
  // the caller is reporting when it acted, and `decided_at` is only where the answer was stored.
  lead_research_origin_needs_campaign: { reason: "research_lead_without_campaign", field: "campaignId" },
  lead_research_origin_needs_job: { reason: "research_lead_untraced", field: "createdByJobId" },
  lead_non_research_origin_has_author: { reason: "manual_lead_author_missing", field: "addedByUserId" },
  lead_ranked_status_needs_score: { reason: "ranked_lead_unscored", field: "status" },
  lead_disqualified_explained: { reason: "disqualification_unexplained", field: "reason" },
  lead_duplicate_names_survivor: { reason: "duplicate_without_survivor", field: "duplicateOfLeadId" },
  lead_duplicate_not_self: { reason: "duplicate_of_itself", field: "duplicateOfLeadId" },
  lead_decision_attributed: { reason: "decision_unattributed", field: "decidedByUserId" },
  lead_decision_stamped: { reason: "decision_undated", field: "at" },
  lead_decision_reason_within_cap: { reason: "value_too_long", field: "reason" },
  lead_decided_after_creation: { reason: "decided_before_created", field: "at" },
  lead_contacted_needs_time: { reason: "contact_undated", field: "at" },
  lead_contacted_after_creation: { reason: "contacted_before_created", field: "at" },
  lead_converted_needs_contact_and_time: { reason: "conversion_without_contact", field: "status" },
  lead_converted_after_contact: { reason: "converted_before_contact", field: "at" },

  // Score versions. `display_value` and `threshold_met` are derived in `recordLeadScore`, so a row that
  // disagrees with its own number can only arrive from a write that bypassed the repository — which is
  // exactly why the check exists, and why it is named rather than left as a 23514.
  lead_score_algorithm_not_blank: { reason: "score_algorithm_blank", field: "algorithmVersion" },
  lead_score_algorithm_within_cap: { reason: "value_too_long", field: "algorithmVersion" },
  lead_score_weights_sum_to_whole: { reason: "score_weights_incomplete", field: "weights" },
  lead_score_weights_within_range: { reason: "score_weight_out_of_range", field: "weights" },
  lead_score_value_within_range: { reason: "score_value_out_of_range", field: "valueTenths" },
  lead_score_display_within_range: { reason: "score_display_mismatch", field: "displayValue" },
  lead_score_display_pairing: { reason: "score_display_mismatch", field: "displayValue" },
  lead_score_display_matches_value: { reason: "score_display_mismatch", field: "displayValue" },
  lead_score_coverage_within_range: { reason: "score_coverage_out_of_range", field: "coverageBps" },
  lead_score_min_coverage_within_range: { reason: "score_coverage_out_of_range", field: "minCoverageBps" },
  lead_score_threshold_within_range: { reason: "score_threshold_out_of_range", field: "threshold" },
  lead_score_below_coverage_floor_unranked: { reason: "scored_below_coverage_floor", field: "valueTenths" },
  lead_score_threshold_met_pairing: { reason: "score_verdict_mismatch", field: "thresholdMet" },
  lead_score_threshold_met_matches_value: { reason: "score_verdict_mismatch", field: "thresholdMet" },
  lead_score_unrankable_explained: { reason: "unranked_lead_unexplained", field: "notRankableReason" },
  lead_score_unrankable_reason_within_cap: { reason: "value_too_long", field: "notRankableReason" },
  lead_score_dimension_value_within_range: { reason: "score_value_out_of_range", field: "dimensions" },
  lead_score_reason_factor_not_blank: { reason: "score_factor_blank", field: "reasons" },
  lead_score_reason_factor_within_cap: { reason: "value_too_long", field: "reasons" },
  lead_score_reason_detail_not_blank: { reason: "score_detail_blank", field: "reasons" },
  lead_score_reason_detail_within_cap: { reason: "value_too_long", field: "reasons" },
  lead_score_reason_contribution_within_range: {
    reason: "score_contribution_out_of_range",
    field: "reasons",
  },
  lead_score_reason_position_non_negative: { reason: "score_reason_position_negative", field: "reasons" },

  // CRM. A board is named and ordered, so the two ways to break it are a blank or a collision; a deal is
  // counted in reports, so the ways to break it are a half-stated value and an outcome nobody explained.
  crm_pipeline_name_not_blank: { reason: "pipeline_name_blank", field: "name" },
  crm_pipeline_name_within_cap: { reason: "value_too_long", field: "name" },
  crm_pipeline_description_within_cap: { reason: "value_too_long", field: "description" },
  crm_stage_name_not_blank: { reason: "stage_name_blank", field: "name" },
  crm_stage_name_within_cap: { reason: "value_too_long", field: "name" },
  crm_stage_position_non_negative: { reason: "stage_position_negative", field: "position" },
  // Reported against the amount rather than the currency: the pair is what is missing, and the caller
  // decides which half to add.
  crm_deal_amount_pairing: { reason: "deal_value_incomplete", field: "amountMinorUnits" },
  crm_deal_amount_non_negative: { reason: "deal_amount_negative", field: "amountMinorUnits" },
  crm_deal_currency_iso: { reason: "currency_not_iso", field: "currency" },
  crm_deal_outcome_exclusive: { reason: "deal_both_outcomes", field: "at" },
  crm_deal_lost_explained: { reason: "deal_loss_unexplained", field: "lossReason" },
  crm_deal_loss_reason_within_cap: { reason: "value_too_long", field: "lossReason" },
  crm_deal_won_after_creation: { reason: "deal_closed_before_created", field: "at" },
  crm_deal_lost_after_creation: { reason: "deal_closed_before_created", field: "at" },
  crm_deal_reason_needs_outcome: { reason: "deal_reason_without_outcome", field: "lossReason" },

  // The audit trail. One check on purpose: `action` is the only column whose emptiness would make the row
  // useless, because a reader searching an audit log searches by what happened. A blank target id is legal —
  // a workspace-wide action has no row to point at.
  audit_event_action_not_blank: { reason: "audit_action_blank", field: "action" },
};

const UNIQUE_CONSTRAINTS: Readonly<Record<string, ConstraintProblem>> = {
  business_entity_domain_within_workspace: { reason: "duplicate_domain_in_workspace", field: "domainKey" },
  workspace_slug_within_organization: { reason: "duplicate_slug_in_organization", field: "slug" },
  workspace_one_default_per_organization: { reason: "duplicate_default_workspace", field: "isDefault" },
  research_plan_version_within_campaign: { reason: "duplicate_plan_version", field: "version" },
  // A replayed message at the same attempt, which is what the key exists to catch.
  research_job_idempotency_within_campaign: { reason: "duplicate_job_attempt", field: "idempotencyKey" },
  // The two partial indexes that make "one lead per company" hold inside a campaign and, separately, for
  // the leads that belong to none. PostgreSQL reports the index name, so both are listed.
  lead_entity_within_campaign: { reason: "duplicate_lead_in_campaign", field: "entityId" },
  lead_entity_without_campaign: { reason: "duplicate_lead_in_workspace", field: "entityId" },
  lead_score_dimension_once_per_version: { reason: "duplicate_score_dimension", field: "dimensions" },
  lead_score_reason_position_once: { reason: "duplicate_reason_position", field: "reasons" },

  // Boards and stages collide on what the user typed, deals on the state they are in. The last one is a
  // partial index, so it only fires while both outcome columns are empty — re-engaging a company whose deal
  // was won or lost last year is allowed.
  crm_pipeline_name_within_workspace: { reason: "duplicate_pipeline_name", field: "name" },
  crm_pipeline_one_default_per_workspace: { reason: "duplicate_default_pipeline", field: "isDefault" },
  crm_stage_name_within_pipeline: { reason: "duplicate_stage_name", field: "name" },
  crm_stage_position_within_pipeline: { reason: "duplicate_stage_position", field: "position" },
  crm_deal_one_open_per_lead_within_pipeline: { reason: "duplicate_open_deal_for_lead", field: "leadId" },
};

/**
 * Reachable mostly from the owner-role paths — a tenant session is refused by the policy first — but the
 * retention job and the migration runner write as the owner, and a misfiled row there must name itself.
 */
const FOREIGN_KEY_CONSTRAINTS: Readonly<Record<string, ConstraintProblem>> = {
  business_entity_scope_fk: { reason: "tenant_scope_mismatch" },
  business_contact_scope_fk: { reason: "tenant_scope_mismatch" },
  evidence_record_scope_fk: { reason: "tenant_scope_mismatch" },
  business_entity_domain_evidence_fk: { reason: "evidence_from_another_workspace", field: "domainEvidenceId" },
  business_contact_evidence_fk: { reason: "evidence_from_another_workspace", field: "evidenceId" },
  business_entity_parent_fk: { reason: "parent_company_missing", field: "parentId" },
  business_contact_entity_fk: { reason: "company_missing", field: "entityId" },
  research_campaign_scope_fk: { reason: "tenant_scope_mismatch" },
  research_plan_version_scope_fk: { reason: "tenant_scope_mismatch" },
  research_job_scope_fk: { reason: "tenant_scope_mismatch" },
  source_query_run_scope_fk: { reason: "tenant_scope_mismatch" },
  research_campaign_approver_fk: { reason: "approver_missing", field: "approvedByUserId" },
  research_plan_version_approver_fk: { reason: "approver_missing", field: "approvedByUserId" },
  research_plan_version_campaign_fk: { reason: "campaign_missing", field: "campaignId" },
  research_job_campaign_fk: { reason: "campaign_missing", field: "campaignId" },
  source_query_run_campaign_fk: { reason: "campaign_missing", field: "campaignId" },
  source_query_run_job_fk: { reason: "job_missing", field: "jobId" },
  lead_scope_fk: { reason: "tenant_scope_mismatch" },
  lead_score_version_scope_fk: { reason: "tenant_scope_mismatch" },
  lead_score_dimension_scope_fk: { reason: "tenant_scope_mismatch" },
  lead_score_reason_scope_fk: { reason: "tenant_scope_mismatch" },
  lead_entity_fk: { reason: "company_missing", field: "entityId" },
  lead_campaign_fk: { reason: "campaign_missing", field: "campaignId" },
  lead_created_by_job_fk: { reason: "job_missing", field: "createdByJobId" },
  lead_added_by_user_fk: { reason: "lead_author_missing", field: "addedByUserId" },
  lead_decided_by_user_fk: { reason: "decision_author_missing", field: "decidedByUserId" },
  lead_duplicate_of_lead_fk: { reason: "duplicate_survivor_missing", field: "duplicateOfLeadId" },
  lead_score_version_fk: { reason: "score_version_missing", field: "scoreVersionId" },
  lead_score_version_lead_fk: { reason: "lead_missing", field: "leadId" },
  lead_score_dimension_version_fk: { reason: "score_version_missing", field: "scoreVersionId" },
  lead_score_reason_version_fk: { reason: "score_version_missing", field: "scoreVersionId" },
  lead_score_reason_evidence_fk: { reason: "evidence_from_another_workspace", field: "evidenceId" },

  crm_pipeline_scope_fk: { reason: "tenant_scope_mismatch" },
  crm_stage_scope_fk: { reason: "tenant_scope_mismatch" },
  crm_deal_scope_fk: { reason: "tenant_scope_mismatch" },
  crm_stage_pipeline_fk: { reason: "pipeline_missing", field: "pipelineId" },
  crm_deal_pipeline_fk: { reason: "pipeline_missing", field: "pipelineId" },
  crm_deal_lead_fk: { reason: "lead_missing", field: "leadId" },
  // One name covers two failures: a stage id that does not exist, and one that exists on another board. The
  // three-column key cannot tell them apart, which is the point — a deal standing in someone else's column
  // is the same fault as a column that was never there.
  crm_deal_stage_fk: { reason: "stage_missing", field: "stageId" },
  crm_deal_opened_by_user_fk: { reason: "deal_author_missing", field: "openedByUserId" },

  // Audit. The scope key is unreachable through a tenant session — the insert policy refuses another
  // workspace first — but a retention job writes as the owner role, where it is the only thing standing
  // between a misfiled audit row and a trail that silently describes the wrong customer.
  audit_event_scope_fk: { reason: "tenant_scope_mismatch" },
  audit_event_actor_user_id_app_user_id_fk: { reason: "audit_actor_missing", field: "actorUserId" },
};

const problemFor = (code: string, constraint: string): ConstraintProblem | undefined => {
  if (code === "23514") return CHECK_CONSTRAINTS[constraint];
  if (code === "23505") return UNIQUE_CONSTRAINTS[constraint];
  if (code === "23503") return FOREIGN_KEY_CONSTRAINTS[constraint];
  return undefined;
};

/**
 * The codes this layer can name. Everything else passes through untouched: a `22012` division by zero or a
 * connection failure is a fault in the software or the link, and dressing it up as a data rule would hide
 * a bug behind a client error — the opposite of what this file is for.
 */
const CLASSIFIED_CODES: readonly string[] = [
  "23514",
  "23505",
  "23503",
  "42501",
  "23502",
  "22001",
  "22003",
];

const reasonWithoutAName = (code: string): ConstraintReason => {
  // 23502 without a column should be impossible, but a client error naming no field beats a 500.
  if (code === "23502") return "required_field_missing";
  if (code === "42501") return "write_refused_by_security_rules";
  // 23505 with an unrecognised name: several tenant-scoped unique targets exist, so say only that it collided.
  if (code === "23505") return "duplicate_row";
  if (code === "23503") return "tenant_scope_mismatch";
  if (code === "22001" || code === "22003") return "value_out_of_range";
  return "constraint_violation";
};

/** `display_name` becomes `displayName`, which is how every repository input names the same value. */
const fieldForColumn = (column: string): string =>
  column.replace(/_+([a-z0-9])/g, (_match, character: string) => character.toUpperCase());

export class DatabaseConstraintError extends Error {
  override readonly name = "DatabaseConstraintError";
  readonly postgresCode: string;
  readonly constraint: string | undefined;
  readonly reason: ConstraintReason;
  readonly field: string | undefined;

  constructor(input: {
    readonly postgresCode: string;
    readonly constraint: string | undefined;
    readonly reason: ConstraintReason;
    readonly field?: string;
    readonly cause: unknown;
  }) {
    // The rule is named, the values are not. `cause` keeps the driver error for the log, which redacts it.
    super(
      `the database refused this write (${input.reason})` +
        (input.constraint === undefined ? "" : ` — constraint ${input.constraint}`),
      { cause: input.cause },
    );
    this.postgresCode = input.postgresCode;
    this.constraint = input.constraint;
    this.reason = input.reason;
    this.field = input.field;
  }
}

/**
 * Names a rejection, or returns the original error untouched.
 *
 * An unmapped constraint is still a rejection the caller must not mistake for success, so it comes back as
 * `constraint_violation` with the name preserved. Falling through to a plain 500 instead would hide a data
 * rule behind a server alert — which is how a policy gap gets shipped.
 */
export const classifyDatabaseError = (error: unknown): unknown => {
  if (typeof error !== "object" || error === null) return error;
  const carrier = error as { code?: unknown; constraint?: unknown; column?: unknown };
  if (typeof carrier.code !== "string" || !CLASSIFIED_CODES.includes(carrier.code)) return error;

  const constraint = typeof carrier.constraint === "string" ? carrier.constraint : undefined;
  const named = constraint === undefined ? undefined : problemFor(carrier.code, constraint);
  const column = typeof carrier.column === "string" ? carrier.column : undefined;
  const field = named?.field ?? (carrier.code === "23502" && column !== undefined ? fieldForColumn(column) : undefined);

  return new DatabaseConstraintError({
    postgresCode: carrier.code,
    constraint,
    reason: named?.reason ?? reasonWithoutAName(carrier.code),
    ...(field === undefined ? {} : { field }),
    cause: error,
  });
};

/** Every constraint name this file claims to know, for the schema-sync test. */
export const KNOWN_CONSTRAINT_NAMES: readonly string[] = [
  ...Object.keys(CHECK_CONSTRAINTS),
  ...Object.keys(UNIQUE_CONSTRAINTS),
  ...Object.keys(FOREIGN_KEY_CONSTRAINTS),
];
