-- Migration: 20261227100000_submit_website_lead_atomic.sql
-- Description: Add consolidated single-round-trip RPC public.submit_website_lead_atomic(...)
-- to cut website lead submission latency from 3 sequential DB round-trips to 1 while
-- preserving EVERY existing security control, rate limit, idempotency guarantee,
-- authoritative specialization routing (PM / PB / both), and atomic rollback.
--
-- Backward compatibility:
-- - Additive only. Does NOT alter or drop public.create_website_lead_atomic(...).
-- - Does NOT modify any existing leads, clients, lead_notes, lead_call_logs,
--   profiles, agency_settings, or website_integrations rows.
-- - Execution restricted strictly to service_role (revoked from PUBLIC, anon, authenticated).

BEGIN;

CREATE OR REPLACE FUNCTION public.submit_website_lead_atomic(
  p_site_key text,
  p_origin text,
  p_has_valid_server_secret boolean,
  p_idempotency_key text,
  p_name text,
  p_phone text,
  p_email text,
  p_service text,
  p_fallback_specialization text,
  p_website_metadata jsonb,
  p_initial_note text,
  p_ip_bucket_key text,
  p_ip_window_seconds integer,
  p_ip_max_requests integer,
  p_phone_bucket_key text,
  p_phone_window_seconds integer,
  p_phone_max_requests integer
)
RETURNS TABLE (
  outcome text,
  allowed_origin text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_site_key text;
  v_clean_origin text;
  v_clean_key text;
  v_clean_ip_bucket text;
  v_clean_phone_bucket text;
  v_site public.website_integrations%ROWTYPE;
  v_matched_origin text := NULL;
  v_specialization text;
  v_service text;
  v_pool_label text;
  v_metadata jsonb;
  v_admin_id uuid;
  v_assigned_to uuid;
  v_lead_id uuid;
  v_clean_note text;
BEGIN
  v_clean_site_key := NULLIF(btrim(COALESCE(p_site_key, '')), '');
  IF v_clean_site_key IS NULL THEN
    RETURN QUERY SELECT 'unregistered_site'::text, NULL::text;
    RETURN;
  END IF;

  -- 1. Live authoritative site lookup (immediate deactivation enforced with zero cache)
  SELECT * INTO v_site
  FROM public.website_integrations
  WHERE site_key = v_clean_site_key;

  IF NOT FOUND OR v_site.is_active IS NOT TRUE THEN
    RETURN QUERY SELECT 'unregistered_site'::text, NULL::text;
    RETURN;
  END IF;

  -- 2. Strict Origin allowlist check (unless caller presented a verified server secret)
  v_clean_origin := NULLIF(lower(btrim(COALESCE(p_origin, ''))), '');
  IF v_clean_origin IS NOT NULL AND EXISTS (
    SELECT 1
    FROM unnest(v_site.allowed_origins) AS o
    WHERE lower(o) = v_clean_origin
  ) THEN
    v_matched_origin := v_clean_origin;
  END IF;

  IF v_matched_origin IS NULL AND COALESCE(p_has_valid_server_secret, false) IS NOT TRUE THEN
    RETURN QUERY SELECT 'origin_forbidden'::text, NULL::text;
    RETURN;
  END IF;

  -- 3. Validate idempotency key
  v_clean_key := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  IF v_clean_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;

  -- Strict global lock order prevents deadlocks across all callers:
  -- 1) website_rl:ip:<hash> -> 2) website_lead_idemp:<key> -> 3) website_rl:phone:<hash> -> 4) lead_assignment_rotation_<spec>

  -- 4. IP abuse rate limit (counts every valid incoming request, including retries)
  v_clean_ip_bucket := NULLIF(btrim(COALESCE(p_ip_bucket_key, '')), '');
  IF v_clean_ip_bucket IS NOT NULL THEN
    IF NOT public.check_website_lead_rate_limit(
      v_clean_ip_bucket,
      p_ip_window_seconds,
      p_ip_max_requests
    ) THEN
      RETURN QUERY SELECT 'ip_rate_limited'::text, v_matched_origin;
      RETURN;
    END IF;
  END IF;

  -- 5. Atomic idempotency claim BEFORE phone quota or round-robin advancement
  PERFORM pg_advisory_xact_lock(hashtext('website_lead_idemp:' || v_clean_key));

  IF EXISTS (
    SELECT 1
    FROM public.leads
    WHERE idempotency_key = v_clean_key
  ) THEN
    RETURN QUERY SELECT 'duplicate'::text, v_matched_origin;
    RETURN;
  END IF;

  -- 6. Phone submission quota (only consumed by genuinely new submissions, never duplicates)
  v_clean_phone_bucket := NULLIF(btrim(COALESCE(p_phone_bucket_key, '')), '');
  IF v_clean_phone_bucket IS NOT NULL THEN
    IF NOT public.check_website_lead_rate_limit(
      v_clean_phone_bucket,
      p_phone_window_seconds,
      p_phone_max_requests
    ) THEN
      RETURN QUERY SELECT 'phone_rate_limited'::text, v_matched_origin;
      RETURN;
    END IF;
  END IF;

  -- 7. Authoritative specialization pool from DB (frontend payloads can never override)
  v_specialization := COALESCE(
    NULLIF(btrim(COALESCE(v_site.default_specialization, '')), ''),
    NULLIF(btrim(COALESCE(p_fallback_specialization, '')), '')
  );

  IF v_specialization IS NOT NULL
     AND v_specialization NOT IN ('performance_marketing', 'personal_branding') THEN
    RAISE EXCEPTION 'Invalid specialization pool: %', v_specialization;
  END IF;

  v_service := NULLIF(btrim(COALESCE(p_service, '')), '');
  IF v_service IS NULL
     OR lower(v_service) IN ('meta form lead', 'meta lead', 'website lead', 'not specified', 'n/a', 'none') THEN
    IF v_specialization = 'performance_marketing' THEN
      v_service := 'Performance Marketing';
    ELSIF v_specialization = 'personal_branding' THEN
      v_service := 'Personal Branding';
    ELSE
      v_service := 'Not specified';
    END IF;
  END IF;

  v_pool_label := CASE
    WHEN v_specialization = 'performance_marketing' THEN 'Performance Marketing'
    WHEN v_specialization = 'personal_branding' THEN 'Personal Branding'
    ELSE NULL
  END;

  v_metadata := COALESCE(p_website_metadata, '{}'::jsonb) || jsonb_build_object(
    'site_key', v_site.site_key,
    'site_label', NULLIF(btrim(COALESCE(v_site.name, '')), ''),
    'specialization_pool', v_pool_label
  );

  -- 8. Resolve earliest active admin as system creator before touching rotation
  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'admin'
    AND is_active = true
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'No active admin profile found to assign as lead creator.';
  END IF;

  -- 9. Advance independent specialization-based round-robin (supports PM, PB, and 'both' reps)
  --    If the subsequent lead or note INSERT fails, PostgreSQL rolls back the entire transaction.
  v_assigned_to := public.assign_next_salesperson(v_specialization);

  INSERT INTO public.leads (
    name,
    phone,
    email,
    source,
    service,
    status,
    notes,
    meta_lead_id,
    meta_form_responses,
    idempotency_key,
    website_metadata,
    received_at,
    assigned_to,
    created_by
  ) VALUES (
    p_name,
    p_phone,
    NULLIF(btrim(COALESCE(p_email, '')), ''),
    'Website',
    v_service,
    'new',
    '',
    NULL,
    NULL,
    v_clean_key,
    v_metadata,
    now(),
    v_assigned_to,
    v_admin_id
  )
  RETURNING id INTO v_lead_id;

  v_clean_note := NULLIF(btrim(COALESCE(p_initial_note, '')), '');
  IF v_clean_note IS NOT NULL THEN
    INSERT INTO public.lead_notes (lead_id, author_id, content)
    VALUES (v_lead_id, v_admin_id, '[Website Enquiry] ' || v_clean_note);
  END IF;

  RETURN QUERY SELECT 'created'::text, v_matched_origin;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_website_lead_atomic(
  text, text, boolean, text, text, text, text, text, text, jsonb, text, text, integer, integer, text, integer, integer
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.submit_website_lead_atomic(
  text, text, boolean, text, text, text, text, text, text, jsonb, text, text, integer, integer, text, integer, integer
) TO service_role;

COMMIT;
