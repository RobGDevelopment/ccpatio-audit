-- Migration 0082: Full Supabase RLS lockdown (67/67 public base tables) + quarantined_orders active dedupe index.
-- Additive & idempotent. Safe on both Supabase Postgres (with anon/authenticated roles + auth.uid()) and local Postgres.
-- Applied alongside drizzle schema without altering src/server/db/schema.ts.
--
-- Least-privilege exception: `public.user_roles` keeps RLS enabled and `anon` fully revoked, while granting
-- `authenticated` SELECT ONLY scoped strictly to `auth.uid() = id` so Next.js middleware (`src/proxy.ts`)
-- and RSC auth gates (`supabase.from("user_roles").select("role").eq("id", user.id)`) continue resolving
-- the signed-in user's own role without exposing any other user's row or allowing writes.

DO $$
DECLARE
  tbl record;
  has_anon boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon');
  has_authenticated boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated');
  has_auth_uid boolean := EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  );
BEGIN
  FOR tbl IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl.tablename);
    IF has_anon THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl.tablename);
    END IF;
    IF has_authenticated THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl.tablename);
    END IF;
  END LOOP;

  -- Least-privilege self-read on public.user_roles for authenticated Supabase sessions.
  IF has_authenticated AND EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user_roles'
  ) THEN
    EXECUTE 'GRANT SELECT ON TABLE public.user_roles TO authenticated';
    IF has_auth_uid AND NOT EXISTS (
      SELECT 1
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'user_roles'
        AND policyname = 'Users can view own role'
    ) THEN
      EXECUTE 'CREATE POLICY "Users can view own role" ON public.user_roles FOR SELECT TO authenticated USING (auth.uid() = id)';
    END IF;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "quarantined_orders_active_source_ext_uidx"
  ON "public"."quarantined_orders" ("source", "external_id", "status")
  WHERE "status" IN ('pending_review', 'post_payment_edit');
