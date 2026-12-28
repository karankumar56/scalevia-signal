-- Row-level security and grants for the lead and scoring tables.
--
-- Separate from 0004 the way 0003 is separate from 0002: 0004 is the Drizzle diff of the schema and this
-- file is what Drizzle cannot express. Without it the new tables are unreachable from a tenant session —
-- `scalevia_app` is granted nothing implicitly, and a missing table grant and a policy refusal both
-- arrive as `42501`.
--
-- The lead row itself is ordinary tenant-owned state: a person edits its status, so all four verbs are
-- granted. Its scoring history is not, for the same reason `source_query_run` is not — see below.

ALTER TABLE "lead" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_score_version" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_score_dimension" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_score_reason" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "lead_in_scope" ON "lead";
CREATE POLICY "lead_in_scope" ON "lead"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

-- A score version, its dimensions and its reasons are insert-and-read only. They are the record of what
-- the product told a user a lead was worth and why, and a ranking that can be quietly rewritten after
-- the fact is not evidence of anything — the same argument that makes a query run immutable. A corrected
-- score is a new version with a later `computed_at`, never an edit; `lead.score_version_id` says which
-- one is current.
--
-- Deleting a lead still removes its history: the cascade runs inside the referential-integrity machinery
-- as the table owner, so it does not need a DELETE grant on the child rows.
DROP POLICY IF EXISTS "lead_score_version_insert_in_scope" ON "lead_score_version";
CREATE POLICY "lead_score_version_insert_in_scope" ON "lead_score_version"
  FOR INSERT TO scalevia_app
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "lead_score_version_read_in_scope" ON "lead_score_version";
CREATE POLICY "lead_score_version_read_in_scope" ON "lead_score_version"
  FOR SELECT TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "lead_score_dimension_insert_in_scope" ON "lead_score_dimension";
CREATE POLICY "lead_score_dimension_insert_in_scope" ON "lead_score_dimension"
  FOR INSERT TO scalevia_app
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "lead_score_dimension_read_in_scope" ON "lead_score_dimension";
CREATE POLICY "lead_score_dimension_read_in_scope" ON "lead_score_dimension"
  FOR SELECT TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "lead_score_reason_insert_in_scope" ON "lead_score_reason";
CREATE POLICY "lead_score_reason_insert_in_scope" ON "lead_score_reason"
  FOR INSERT TO scalevia_app
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "lead_score_reason_read_in_scope" ON "lead_score_reason";
CREATE POLICY "lead_score_reason_read_in_scope" ON "lead_score_reason"
  FOR SELECT TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON "lead" TO scalevia_app;
GRANT SELECT, INSERT ON "lead_score_version" TO scalevia_app;
GRANT SELECT, INSERT ON "lead_score_dimension" TO scalevia_app;
GRANT SELECT, INSERT ON "lead_score_reason" TO scalevia_app;
