/*
# Website Integrations Registry (`public.website_integrations`)

## Purpose
Replaces manual `WEBSITE_LEAD_SITES_JSON` secret editing with a dynamic,
database-backed website registry managed by CRM administrators through the
server-side `website-admin` Edge Function and consumed directly by
`website-lead-intake`.

## Security & Access Model
- RLS enabled on `public.website_integrations`.
- Active CRM Admins (`public.is_admin()`) have read-only `SELECT` access via RLS.
- Non-admin employees (including salespeople) and `anon` have ZERO access.
- Direct browser `INSERT`, `UPDATE`, and `DELETE` are completely blocked via
  revoked table grants AND a `BEFORE INSERT OR UPDATE OR DELETE` guard trigger.
- Only `service_role` (invoked by JWT-verified `website-admin` after `requireAdmin`
  validation, and read by `website-lead-intake`) may write to this table.
- `site_key` is a unique, random public identifier (not an authentication secret)
  and is immutable once created so live landing pages do not break on edit.
*/

CREATE TABLE IF NOT EXISTS public.website_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name, E' \t\n\r\f\v')) BETWEEN 2 AND 120),
  site_key text NOT NULL UNIQUE CHECK (site_key ~ '^[a-z0-9][a-z0-9_-]{7,63}$'),
  primary_origin text NOT NULL CHECK (primary_origin ~ '^https?://[^/\s]+$'),
  allowed_origins text[] NOT NULL CHECK (cardinality(allowed_origins) >= 1),
  default_specialization text NOT NULL CHECK (
    default_specialization IN ('performance_marketing', 'personal_branding')
  ),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate website names and duplicate (primary_origin, default_specialization) entries
CREATE UNIQUE INDEX IF NOT EXISTS website_integrations_name_lower_idx
  ON public.website_integrations (lower(btrim(name)));

CREATE UNIQUE INDEX IF NOT EXISTS website_integrations_origin_spec_idx
  ON public.website_integrations (lower(primary_origin), default_specialization);

CREATE INDEX IF NOT EXISTS website_integrations_active_site_key_idx
  ON public.website_integrations (site_key)
  WHERE is_active = true;

-- Defense-in-depth guard trigger (blocks direct client writes, deletes, and site_key mutation)
CREATE OR REPLACE FUNCTION public.guard_website_integrations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Website integrations cannot be deleted. Deactivate the website instead.';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Website integrations can only be managed through the website-admin service.';
  END IF;

  NEW.name := btrim(COALESCE(NEW.name, ''), E' \t\n\r\f\v');
  NEW.description := btrim(COALESCE(NEW.description, ''), E' \t\n\r\f\v');
  NEW.primary_origin := lower(btrim(COALESCE(NEW.primary_origin, ''), E' \t\n\r\f\v'));

  IF TG_OP = 'INSERT' THEN
    NEW.site_key := lower(btrim(COALESCE(NEW.site_key, ''), E' \t\n\r\f\v'));
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  -- UPDATE guards
  IF NEW.site_key IS DISTINCT FROM OLD.site_key THEN
    RAISE EXCEPTION 'Website site_key is immutable once created.';
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Website audit metadata is immutable.';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_website_integrations ON public.website_integrations;
CREATE TRIGGER trg_guard_website_integrations
  BEFORE INSERT OR UPDATE OR DELETE ON public.website_integrations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_website_integrations();

-- Strict Row-Level Security & Table Grants
ALTER TABLE public.website_integrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.website_integrations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.website_integrations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.website_integrations TO service_role;

DROP POLICY IF EXISTS "admins can read website integrations" ON public.website_integrations;
CREATE POLICY "admins can read website integrations"
  ON public.website_integrations
  FOR SELECT
  TO authenticated
  USING (public.is_admin());
