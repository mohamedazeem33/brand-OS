-- Migration: 20261226230000_add_both_salesperson_specialization.sql
-- Description: Support 'both' salesperson specialization eligibility with
-- independent PM and PB round-robin timestamps on public.profiles while
-- preserving legacy unmapped Meta form routing and all existing records.
--
-- Safety:
-- - Additive only: does NOT modify leads, clients, lead_notes, lead_call_logs,
--   agency_settings, website_integrations, attendance, or finance data.
-- - 'both' is a salesperson eligibility value ONLY; target lead routing pools
--   passed to assign_next_salesperson() remain strictly 'performance_marketing',
--   'personal_branding', or NULL (legacy global rotation).

BEGIN;

-- 1. Allow 'both' on public.profiles.specialization (keep sales-only constraint intact)
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_specialization_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_specialization_check
  CHECK (
    specialization IS NULL
    OR specialization IN ('performance_marketing', 'personal_branding', 'both')
  );

-- 2. Add independent PM and PB round-robin timestamps (preserve legacy last_assigned_at)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS last_pm_assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_pb_assigned_at timestamptz;

-- 3. Initialize new pool timestamps from existing last_assigned_at for current pool
--    so ongoing rotation order is preserved without touching any lead/client records.
UPDATE public.profiles
SET last_pm_assigned_at = last_assigned_at
WHERE role = 'sales'
  AND specialization = 'performance_marketing'
  AND last_assigned_at IS NOT NULL
  AND last_pm_assigned_at IS NULL;

UPDATE public.profiles
SET last_pb_assigned_at = last_assigned_at
WHERE role = 'sales'
  AND specialization = 'personal_branding'
  AND last_assigned_at IS NOT NULL
  AND last_pb_assigned_at IS NULL;

-- 4. Partial indexes for fast independent PM / PB pool round-robin lookups
CREATE INDEX IF NOT EXISTS profiles_sales_pm_pool_idx
  ON public.profiles(last_pm_assigned_at ASC NULLS FIRST, created_at ASC)
  WHERE role = 'sales'
    AND is_active = true
    AND specialization IN ('performance_marketing', 'both');

CREATE INDEX IF NOT EXISTS profiles_sales_pb_pool_idx
  ON public.profiles(last_pb_assigned_at ASC NULLS FIRST, created_at ASC)
  WHERE role = 'sales'
    AND is_active = true
    AND specialization IN ('personal_branding', 'both');

-- 5. Update assign_next_salesperson(p_specialization text DEFAULT NULL)
--    - PM & PB pools include salespeople with specialization = 'both'
--    - PM uses last_pm_assigned_at; PB uses last_pb_assigned_at (fully independent)
--    - Legacy NULL pool keeps using last_assigned_at across all active salespeople
--    - Rejects 'both' as a target incoming lead specialization
--    - Uses clock_timestamp() so sequential assignments inside fast bursts or the
--      same transaction advance monotonically without breaking FIFO rotation.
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
  assigned_ts timestamptz;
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

  assigned_ts := clock_timestamp();

  IF clean_spec IS NULL THEN
    -- Legacy global rotation (used only when form/caller has no specialization)
    SELECT id INTO selected_sales_id
    FROM public.profiles
    WHERE role = 'sales'
      AND is_active = true
    ORDER BY last_assigned_at ASC NULLS FIRST, created_at ASC
    LIMIT 1;

    IF selected_sales_id IS NOT NULL THEN
      UPDATE public.profiles
      SET last_assigned_at = assigned_ts
      WHERE id = selected_sales_id;
    END IF;
  ELSIF clean_spec = 'performance_marketing' THEN
    -- Strict PM pool rotation including 'both' reps (never falls back to PB-only reps)
    SELECT id INTO selected_sales_id
    FROM public.profiles
    WHERE role = 'sales'
      AND is_active = true
      AND specialization IN ('performance_marketing', 'both')
    ORDER BY last_pm_assigned_at ASC NULLS FIRST, created_at ASC
    LIMIT 1;

    IF selected_sales_id IS NOT NULL THEN
      UPDATE public.profiles
      SET last_pm_assigned_at = assigned_ts,
          last_assigned_at = assigned_ts
      WHERE id = selected_sales_id;
    END IF;
  ELSE
    -- Strict PB pool rotation including 'both' reps (never falls back to PM-only reps)
    SELECT id INTO selected_sales_id
    FROM public.profiles
    WHERE role = 'sales'
      AND is_active = true
      AND specialization IN ('personal_branding', 'both')
    ORDER BY last_pb_assigned_at ASC NULLS FIRST, created_at ASC
    LIMIT 1;

    IF selected_sales_id IS NOT NULL THEN
      UPDATE public.profiles
      SET last_pb_assigned_at = assigned_ts,
          last_assigned_at = assigned_ts
      WHERE id = selected_sales_id;
    END IF;
  END IF;

  -- Returns NULL if the target pool has no active eligible salesperson (lead stays unassigned)
  RETURN selected_sales_id;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_next_salesperson(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.assign_next_salesperson(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_next_salesperson(text) TO service_role;

COMMIT;
