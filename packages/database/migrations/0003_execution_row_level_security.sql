-- Row-level security and grants for the research execution tables.
--
-- Separate from 0002 on purpose: 0002 is the Drizzle diff of the schema, and this file is the part
-- Drizzle cannot express. Keeping them apart also means a self-hoster can read the isolation rules
-- for these tables without unpicking them from the DDL.
--
-- Without this migration the new tables are unreachable from a tenant session: `scalevia_app` is
-- granted nothing implicitly, and a missing table grant and a policy refusal both arrive as
-- `42501`. That distinction is worth knowing when a deployment is being debugged, so grants and
-- policies are stated here together and verified by the live suite.

ALTER TABLE "research_campaign" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "research_plan_version" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "research_job" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "source_query_run" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "research_campaign_in_scope" ON "research_campaign";
CREATE POLICY "research_campaign_in_scope" ON "research_campaign"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "research_plan_version_in_scope" ON "research_plan_version";
CREATE POLICY "research_plan_version_in_scope" ON "research_plan_version"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "research_job_in_scope" ON "research_job";
CREATE POLICY "research_job_in_scope" ON "research_job"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

-- A query run is the record of what was actually sent. It is insert-and-read only: rewriting the
-- count a provider returned is exactly the falsification this table exists to prevent, so UPDATE
-- and DELETE are neither granted nor covered by a policy. A correction is a new row with a later
-- `attempted_at`, not an edit.
DROP POLICY IF EXISTS "source_query_run_insert_in_scope" ON "source_query_run";
CREATE POLICY "source_query_run_insert_in_scope" ON "source_query_run"
  FOR INSERT TO scalevia_app
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "source_query_run_read_in_scope" ON "source_query_run";
CREATE POLICY "source_query_run_read_in_scope" ON "source_query_run"
  FOR SELECT TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON "research_campaign" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "research_plan_version" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "research_job" TO scalevia_app;
GRANT SELECT, INSERT ON "source_query_run" TO scalevia_app;
