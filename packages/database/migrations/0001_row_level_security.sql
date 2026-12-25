-- Row-level security and the restricted application role.
--
-- Why a separate role: Supabase's `postgres` connection owns these tables, and PostgreSQL does
-- not apply RLS to a table's owner unless it is forced. Enabling policies without a role that is
-- subject to them would produce tests that pass while protecting nothing. The API's privileged
-- connection keeps enforcing isolation in the repository layer; `scalevia_app` is the second line,
-- and the one a forgotten tenant filter runs into.
--
-- Authentication and tenant bootstrap (finding a user by identity subject before any workspace
-- context exists) must run on the privileged connection. This role only reaches rows that are
-- already inside a declared tenant.
--
-- Every statement is re-runnable, because a setup script that only works on a virgin database is
-- a script nobody can repair.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scalevia_app') THEN
    CREATE ROLE scalevia_app NOLOGIN;
  END IF;
END $$;

REVOKE ALL ON SCHEMA public FROM scalevia_app;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM scalevia_app;

-- The claim a session makes about which tenant it is working in. Set per transaction by the
-- repository layer, never derived from client input.
CREATE OR REPLACE FUNCTION public.current_workspace_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN coalesce(current_setting('app.workspace_id', true), '') ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    THEN current_setting('app.workspace_id', true)::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.current_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN coalesce(current_setting('app.organization_id', true), '') ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    THEN current_setting('app.organization_id', true)::uuid
    ELSE NULL
  END;
$$;

-- Both halves of the scope must match. `workspace_id` alone would admit a row from another
-- organization if a workspace id were ever guessed; the pair turns that into a contradiction.
CREATE OR REPLACE FUNCTION public.in_scope(workspace_id uuid, organization_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT workspace_id = public.current_workspace_id()
     AND organization_id = public.current_organization_id();
$$;

GRANT USAGE ON SCHEMA public TO scalevia_app;
GRANT EXECUTE ON FUNCTION public.current_workspace_id() TO scalevia_app;
GRANT EXECUTE ON FUNCTION public.current_organization_id() TO scalevia_app;
GRANT EXECUTE ON FUNCTION public.in_scope(uuid, uuid) TO scalevia_app;

ALTER TABLE "organization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "app_user" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "workspace_member" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invitation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "evidence_record" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "business_entity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "business_contact" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "organization_self" ON "organization";
CREATE POLICY "organization_self" ON "organization"
  FOR SELECT TO scalevia_app
  USING (id = public.current_organization_id());

-- A membership row is visible only to sessions already inside the organization it belongs to.
DROP POLICY IF EXISTS "membership_in_organization" ON "membership";
CREATE POLICY "membership_in_organization" ON "membership"
  FOR ALL TO scalevia_app
  USING (organization_id = public.current_organization_id())
  WITH CHECK (organization_id = public.current_organization_id());

-- A user record is readable only because a membership links them to this organization. The
-- subquery reads `membership`, whose own policy does not reference `app_user`, so the two
-- policies cannot recurse into each other.
DROP POLICY IF EXISTS "app_user_visible_to_their_organization" ON "app_user";
CREATE POLICY "app_user_visible_to_their_organization" ON "app_user"
  FOR SELECT TO scalevia_app
  USING (
    EXISTS (
      SELECT 1 FROM "membership" m
      WHERE m.user_id = "app_user".id
        AND m.organization_id = public.current_organization_id()
    )
  );

DROP POLICY IF EXISTS "workspace_self" ON "workspace";
CREATE POLICY "workspace_self" ON "workspace"
  FOR ALL TO scalevia_app
  USING (
    id = public.current_workspace_id()
    AND organization_id = public.current_organization_id()
  )
  WITH CHECK (
    id = public.current_workspace_id()
    AND organization_id = public.current_organization_id()
  );

DROP POLICY IF EXISTS "workspace_member_in_scope" ON "workspace_member";
CREATE POLICY "workspace_member_in_scope" ON "workspace_member"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "invitation_in_scope" ON "invitation";
CREATE POLICY "invitation_in_scope" ON "invitation"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "evidence_in_scope" ON "evidence_record";
CREATE POLICY "evidence_in_scope" ON "evidence_record"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "business_entity_in_scope" ON "business_entity";
CREATE POLICY "business_entity_in_scope" ON "business_entity"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "business_contact_in_scope" ON "business_contact";
CREATE POLICY "business_contact_in_scope" ON "business_contact"
  FOR ALL TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id))
  WITH CHECK (public.in_scope(workspace_id, organization_id));

-- Audit is append-only. Revoking UPDATE/DELETE covers the restricted role; the trigger also stops
-- the owning role, so "we never rewrite the audit trail" is a database fact rather than a policy.
--
-- A guarded exception exists because deletion is a real requirement later: a customer closing an
-- account is entitled to have their records removed, and an erasure the schema makes impossible is
-- a problem deferred onto a human. It requires role membership as well as a session flag, so an
-- application connection cannot reach it by setting the GUC alone.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scalevia_admin') THEN
    CREATE ROLE scalevia_admin NOLOGIN;
  END IF;
END $$;
GRANT scalevia_admin TO postgres;

CREATE OR REPLACE FUNCTION public.reject_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF coalesce(current_setting('app.audit_mutation', true), '') = 'on'
     AND pg_has_role(current_user, 'scalevia_admin', 'MEMBER')
  THEN
    RETURN CASE WHEN TG_OP = 'UPDATE' THEN NEW ELSE OLD END;
  END IF;
  RAISE EXCEPTION 'audit_event is append-only: % blocked', TG_OP
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS "audit_event_append_only" ON "audit_event";
CREATE TRIGGER "audit_event_append_only"
  BEFORE UPDATE OR DELETE ON "audit_event"
  FOR EACH ROW EXECUTE FUNCTION public.reject_audit_mutation();

DROP POLICY IF EXISTS "audit_event_insert_in_scope" ON "audit_event";
CREATE POLICY "audit_event_insert_in_scope" ON "audit_event"
  FOR INSERT TO scalevia_app
  WITH CHECK (public.in_scope(workspace_id, organization_id));

DROP POLICY IF EXISTS "audit_event_read_in_scope" ON "audit_event";
CREATE POLICY "audit_event_read_in_scope" ON "audit_event"
  FOR SELECT TO scalevia_app
  USING (public.in_scope(workspace_id, organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON "membership" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "workspace" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "workspace_member" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "invitation" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "evidence_record" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "business_entity" TO scalevia_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "business_contact" TO scalevia_app;
GRANT SELECT ON "organization", "app_user" TO scalevia_app;
-- Deliberately no UPDATE or DELETE on audit_event.
GRANT INSERT, SELECT ON "audit_event" TO scalevia_app;

-- Lets the migration runner and the isolation tests assume the restricted role.
GRANT scalevia_app TO postgres;
