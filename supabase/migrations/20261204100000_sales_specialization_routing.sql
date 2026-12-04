-- Migration: 20261204100000_sales_specialization_routing.sql
-- Description: Add sales specialization support on public.profiles and update
-- assign_next_salesperson() to support independent, concurrency-safe round-robin
-- pools per specialization while preserving legacy unparameterized behavior.

BEGIN;

-- 1. Add nullable specialization column to public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS specialization text;

-- 2. Restrict allowed specialization values and enforce sales-role-only invariant
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_specialization_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_specialization_check
  CHECK (
    specialization IS NULL
    OR specialization IN ('performance_marketing', 'personal_branding')
  );

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_sales_only_specialization_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_sales_only_specialization_check
  CHECK (role = 'sales' OR specialization IS NULL);

-- 3. Index for fast pool-scoped round-robin lookup
CREATE INDEX IF NOT EXISTS profiles_sales_pool_idx
  ON public.profiles(specialization, last_assigned_at, created_at)
  WHERE role = 'sales' AND is_active = true;

-- 4. Grant service_role column update privilege for team-admin edge function
-- (authenticated/anon roles remain blocked from modifying role, is_active, or specialization)
GRANT UPDATE (specialization) ON public.profiles TO service_role;

-- 5. Seed initial active salesperson Anu into Performance Marketing if unset
UPDATE public.profiles
SET specialization = 'performance_marketing',
    updated_at = now()
WHERE role = 'sales'
  AND specialization IS NULL
  AND (
    id = 'e83ba695-c953-4946-86db-7ad5ed537f4d'::uuid
    OR lower(full_name) = 'anu'
  );

-- 6. Replace 0-arg assign_next_salesperson() cleanly to avoid PostgREST overload ambiguity
DROP FUNCTION IF EXISTS public.assign_next_salesperson();

CREATE OR REPLACE FUNCTION public.assign_next_salesperson(
  p_specialization text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  clean_spec text;
  selected_sales_id uuid;
BEGIN
  clean_spec := NULLIF(btrim(p_specialization), '');

  IF clean_spec IS NOT NULL
     AND clean_spec NOT IN ('performance_marketing', 'personal_branding') THEN
    RAISE EXCEPTION 'Invalid salesperson specialization: %', clean_spec;
  END IF;

  -- Pool-scoped transaction advisory lock serializes assignment within each pool
  -- independently without cross-pool lock contention.
  PERFORM pg_advisory_xact_lock(
    hashtext('lead_assignment_rotation_' || COALESCE(clean_spec, 'legacy_all'))
  );

  IF clean_spec IS NULL THEN
    -- Legacy global rotation (used only when form/caller has no specialization)
    SELECT id INTO selected_sales_id
    FROM public.profiles
    WHERE role = 'sales'
      AND is_active = true
    ORDER BY last_assigned_at ASC NULLS FIRST, created_at ASC
    LIMIT 1;
  ELSE
    -- Strict pool-scoped rotation: never falls back to another specialization
    SELECT id INTO selected_sales_id
    FROM public.profiles
    WHERE role = 'sales'
      AND is_active = true
      AND specialization = clean_spec
    ORDER BY last_assigned_at ASC NULLS FIRST, created_at ASC
    LIMIT 1;
  END IF;

  IF selected_sales_id IS NOT NULL THEN
    UPDATE public.profiles
    SET last_assigned_at = now()
    WHERE id = selected_sales_id;
  END IF;

  -- Returns NULL if the target pool has no active salesperson (lead stays unassigned)
  RETURN selected_sales_id;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_next_salesperson(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.assign_next_salesperson(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_next_salesperson(text) TO service_role;

COMMIT;
