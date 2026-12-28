-- Row-level security, an immutability trigger and grants for the CRM tables.
--
-- Separate from 0006 the way 0003 is separate from 0002 and 0005 from 0004: 0006 is the Drizzle diff of
-- the schema and this file is what Drizzle cannot express. Without it the new tables are unreachable from a
-- tenant session — `scalevia_app` is granted nothing implicitly, and a missing table grant and a policy
-- refusal both arrive as `42501`.
--
-- A pipeline and its stages are configuration a user edits, so they take the ordinary in-scope policy with
-- all four verbs. A deal takes the same policy plus a trigger, because one part of it is not editable.

ALTER TABLE "crm_pipeline" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_stage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_deal" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "crm_pipeline_in_scope" ON "crm_pipeline";
CREATE POLICY "crm_pipeline_in_scope" ON "crm_pipeline"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "crm_stage_in_scope" ON "crm_stage";
CREATE POLICY "crm_stage_in_scope" ON "crm_stage"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "crm_deal_in_scope" ON "crm_deal";
CREATE POLICY "crm_deal_in_scope" ON "crm_deal"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

-- A deal moves, gets re-valued and is renamed like any working row — except for its outcome. Once `won_at`
-- or `lost_at` holds a time, that time cannot be changed or cleared, because a deal counted in a revenue
-- figure must not silently return to the open pipeline. Reopening one is a recorded correction, and the
-- tables that would record it (`activity`, `field_history`) are Phase 4; until they exist, the outcome stays
-- put. `repositories/crm.ts` refuses the same move first, with a reason a caller can show — this is the
-- backstop for the write that does not come through this package.
--
-- A trigger rather than a policy clause. The first version of this rule was written as
-- `WITH CHECK (crm_deal.won_at IS NULL OR crm_deal.won_at = won_at)`, on the reading that a column
-- qualified with the table name is the stored row inside an UPDATE policy. Measured against the live
-- server, it is not: clearing `won_at` was accepted, because both references are the row being written. A
-- policy can test the new row or the old row, never the two against each other, which is why `audit_event`
-- is protected the same way.
CREATE OR REPLACE FUNCTION public.crm_deal_outcome_frozen()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- The same two-key escape as `audit_event`: an operator has to hold `scalevia_admin` *and* ask for it.
  -- Repairing a genuinely wrong closure is possible, it is just not something a connection can do by
  -- setting a variable, and it leaves no silent trace because nothing in the application sets it.
  IF coalesce(current_setting('app.crm_mutation', true), '') = 'on'
     AND pg_has_role(current_user, 'scalevia_admin', 'MEMBER')
  THEN
    RETURN NEW;
  END IF;
  IF (OLD.won_at IS NOT NULL AND NEW.won_at IS DISTINCT FROM OLD.won_at)
     OR (OLD.lost_at IS NOT NULL AND NEW.lost_at IS DISTINCT FROM OLD.lost_at)
  THEN
    RAISE EXCEPTION 'a closed deal keeps its outcome: won_at and lost_at are not editable'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "crm_deal_outcome_frozen" ON "crm_deal";
CREATE TRIGGER "crm_deal_outcome_frozen"
  BEFORE UPDATE ON "crm_deal"
  FOR EACH ROW EXECUTE FUNCTION public.crm_deal_outcome_frozen();

GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_pipeline" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_stage" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_deal" TO scalevia_app;
