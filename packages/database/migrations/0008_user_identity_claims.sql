-- The acting user's claim, and the read policies that need it.
--
-- Why this was not in 0001: every policy there keys on the tenant pair alone, which is correct for
-- research records and impossible for the first thing a signed-in person has to do — list the workspaces
-- they belong to and choose one. A session can only see the workspace it was already pointed at, so
-- "which workspaces may I open?" had no answer that row-level security could give. Migration 0001 left
-- `app.user_id` out deliberately rather than inventing a claim before an identity provider was chosen.
-- That decision was made on 2026-12-28, so this adds the claim.
--
-- What this does NOT do is widen what anyone can read about anyone else. Every policy here is SELECT-only
-- and every one of them is keyed on `current_user_id()`, which the session sets from a verified access
-- token and never from a client-supplied id. Writes still go through `in_scope()`, so a caller cannot file
-- a row somewhere it merely has permission to *see*. When no identity is carried — a worker, a job — the
-- claim is absent, `current_user_id()` is NULL, and each of these policies is false. Fail-closed is the
-- default, not a fallback.
--
-- Every statement is re-runnable, because a migration that only works on a virgin database is a migration
-- nobody can repair.

-- The same regex guard as the tenant claims: a GUC a human can type into a session must not be castable
-- into something a policy compares against a uuid column. Anything malformed is NULL, and NULL makes the
-- policy false rather than throwing inside someone else's query.
CREATE OR REPLACE FUNCTION public.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN coalesce(current_setting('app.user_id', true), '') ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    THEN current_setting('app.user_id', true)::uuid
    ELSE NULL
  END;
$$;

GRANT USAGE ON SCHEMA public TO scalevia_app;
GRANT EXECUTE ON FUNCTION public.current_user_id() TO scalevia_app;

-- A user's own account row. `app_user_visible_to_their_organization` already admits colleagues inside the
-- current organization; this admits the caller from anywhere, which is what lets a session confirm its own
-- status and verification without holding a tenant claim at all.
DROP POLICY IF EXISTS "app_user_self" ON "app_user";
CREATE POLICY "app_user_self" ON "app_user"
  FOR SELECT TO scalevia_app
  USING (id = public.current_user_id());

-- The caller's own organization roles, in every organization. This is deliberately not restricted to the
-- claimed organization: the guard has to answer "which organizations is this person in, and as what"
-- before any organization has been chosen. It exposes the caller's own memberships and nothing else.
DROP POLICY IF EXISTS "membership_self" ON "membership";
CREATE POLICY "membership_self" ON "membership"
  FOR SELECT TO scalevia_app
  USING (user_id = public.current_user_id());

-- Same reasoning for workspace grants. Without this, the workspace listing below could not read its own
-- subquery: `workspace_member_in_scope` only admits rows inside the claimed workspace, and the whole
-- point is to find the workspaces that are *not* the claimed one.
DROP POLICY IF EXISTS "workspace_member_self" ON "workspace_member";
CREATE POLICY "workspace_member_self" ON "workspace_member"
  FOR SELECT TO scalevia_app
  USING (user_id = public.current_user_id());

-- A workspace is readable when the caller holds a live grant on it *and* a live membership in the
-- organization that owns it. Both halves matter: a leftover workspace_member row under a revoked
-- organization membership must not keep a tenant visible, and the organization clause means a guessed
-- user id cannot reach across the tenant boundary that the claim already names.
--
-- The subqueries read membership and workspace_member, whose policies reference neither each other nor
-- workspace, so no policy can recurse into itself.
DROP POLICY IF EXISTS "workspace_visible_to_its_members" ON "workspace";
CREATE POLICY "workspace_visible_to_its_members" ON "workspace"
  FOR SELECT TO scalevia_app
  USING (
    "workspace".organization_id = public.current_organization_id()
    AND EXISTS (
      SELECT 1 FROM "workspace_member" wm
      WHERE wm.workspace_id = "workspace".id
        AND wm.user_id = public.current_user_id()
        AND wm.revoked_at IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM "membership" m
      WHERE m.organization_id = "workspace".organization_id
        AND m.user_id = public.current_user_id()
        AND m.revoked_at IS NULL
    )
  );
