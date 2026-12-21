/*
# Website Lead Intake — Additive Schema, Attribution Protection & Rate Limiting

## 1. Backward-Compatible Schema Extensions
- `public.leads` & `public.clients`:
  - Expand `source` CHECK constraint to include `'Website'`:
    `('Meta Ads', 'Referral', 'Phone Call', 'Website', 'Other')`
    so Website leads can be created, filtered, and converted to Clients cleanly.
- `public.leads`:
  - `idempotency_key`: nullable `text` with unique partial index (`leads_idempotency_key_idx`)
    for reliable deduplication of repeated website form submissions.
  - `website_metadata`: nullable `jsonb` storing read-only website/campaign attribution
    (`version`, `site_key`, `site_label`, `landing_page`, `campaign`, `page_url`, `referrer`,
    `utm_*`, `specialization_pool`, and sanitized `custom_fields`).
  - Existing `meta_lead_id`, `meta_form_responses`, `notes`, and all existing rows remain untouched.

## 2. Immutability & Role Safeguards
- `protect_lead_ownership()` (BEFORE UPDATE):
  - Preserves all existing Meta source lock, Meta form responses lock, and role/ownership rules.
  - Blocks non-`service_role` callers from modifying `website_metadata` or `idempotency_key`.
- `protect_lead_meta_responses_on_insert()` (BEFORE INSERT):
  - Preserves existing Meta response insert protection.
  - Blocks non-`service_role` callers from forging `website_metadata` or `idempotency_key` on insert.

## 3. Durable Service-Role-Only Rate Limiting
- `public.website_lead_rate_limits`: RLS enabled, zero grants to `anon`/`authenticated`.
- `public.check_website_lead_rate_limit(p_bucket_key, p_window_seconds, p_max_requests)`:
  Atomic, advisory-locked sliding-window rate limiter restricted to `service_role`.
*/

-- 1. Expand source CHECK constraint on public.leads and public.clients to include 'Website'
ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_source_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_source_check
  CHECK (source IN ('Meta Ads', 'Referral', 'Phone Call', 'Website', 'Other'));

ALTER TABLE public.clients
  DROP CONSTRAINT IF EXISTS clients_source_check;
ALTER TABLE public.clients
  ADD CONSTRAINT clients_source_check
  CHECK (source IN ('Meta Ads', 'Referral', 'Phone Call', 'Website', 'Other'));

-- 2. Add idempotency_key and website_metadata columns on public.leads
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS idempotency_key text DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS website_metadata jsonb DEFAULT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS leads_idempotency_key_idx
  ON public.leads(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. Update BEFORE UPDATE trigger function protect_lead_ownership()
CREATE OR REPLACE FUNCTION public.protect_lead_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Rule 1: Universal Source Lock for Meta-Origin Leads
  IF OLD.meta_lead_id IS NOT NULL AND NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'Cannot modify the source of a Meta-origin lead.';
  END IF;

  -- Rule 2: Immutable Meta Form Responses for all authenticated users (including admins)
  -- Only service_role (webhook ingestion / enrichment) may populate or update this column.
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NEW.meta_form_responses IS DISTINCT FROM OLD.meta_form_responses THEN
    RAISE EXCEPTION 'Meta form responses are read-only and cannot be modified.';
  END IF;

  -- Rule 2b: Immutable Website Attribution & Idempotency Key for non-service_role callers
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND (
       NEW.website_metadata IS DISTINCT FROM OLD.website_metadata
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     ) THEN
    RAISE EXCEPTION 'Website attribution metadata is read-only and cannot be modified.';
  END IF;

  -- Rule 3: Service role and Admins have full access to manage all other fields (including soft delete/restore)
  IF auth.role() = 'service_role' OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  -- Rule 4: Non-Admin Restrictions
  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Cannot modify the created_by field.';
  END IF;

  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at OR NEW.deleted_by IS DISTINCT FROM OLD.deleted_by THEN
    RAISE EXCEPTION 'Only administrators can delete or restore leads.';
  END IF;

  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    RAISE EXCEPTION 'Cannot modify the assigned salesperson.';
  END IF;

  RETURN NEW;
END;
$$;

-- 4. Update BEFORE INSERT guard to also prevent non-service_role forging of website_metadata / idempotency_key
CREATE OR REPLACE FUNCTION public.protect_lead_meta_responses_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NEW.meta_form_responses IS NOT NULL THEN
    RAISE EXCEPTION 'Meta form responses can only be written by the Meta webhook service.';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND (NEW.website_metadata IS NOT NULL OR NEW.idempotency_key IS NOT NULL) THEN
    RAISE EXCEPTION 'Website attribution metadata can only be written by the website intake service.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_lead_meta_responses_insert ON public.leads;
CREATE TRIGGER protect_lead_meta_responses_insert
  BEFORE INSERT ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_lead_meta_responses_on_insert();

-- 5. Service-role-only durable rate-limiting table and atomic sliding-window RPC
CREATE TABLE IF NOT EXISTS public.website_lead_rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS website_lead_rate_limits_bucket_created_idx
  ON public.website_lead_rate_limits(bucket_key, created_at DESC);

ALTER TABLE public.website_lead_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.website_lead_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.website_lead_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.check_website_lead_rate_limit(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_requests integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_key text;
  v_cutoff timestamptz;
  v_recent_count integer;
BEGIN
  v_clean_key := NULLIF(btrim(COALESCE(p_bucket_key, '')), '');
  IF v_clean_key IS NULL THEN
    RAISE EXCEPTION 'Rate limit bucket key is required.';
  END IF;
  IF p_window_seconds IS NULL OR p_window_seconds <= 0 OR p_max_requests IS NULL OR p_max_requests <= 0 THEN
    RAISE EXCEPTION 'Invalid rate limit window or max requests.';
  END IF;

  -- Serialize concurrent checks for the same bucket key
  PERFORM pg_advisory_xact_lock(hashtext('website_rl:' || v_clean_key));

  v_cutoff := now() - make_interval(secs => p_window_seconds);

  -- Prune expired entries for this bucket
  DELETE FROM public.website_lead_rate_limits
  WHERE bucket_key = v_clean_key
    AND created_at < v_cutoff;

  SELECT COUNT(*) INTO v_recent_count
  FROM public.website_lead_rate_limits
  WHERE bucket_key = v_clean_key
    AND created_at >= v_cutoff;

  IF v_recent_count >= p_max_requests THEN
    RETURN false;
  END IF;

  INSERT INTO public.website_lead_rate_limits (bucket_key, created_at)
  VALUES (v_clean_key, now());

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.check_website_lead_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_website_lead_rate_limit(text, integer, integer) TO service_role;
