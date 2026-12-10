/*
# Separate Structured Meta Form Responses from Editable Internal Notes

## 1. Additive Schema Extension
- `public.leads`:
  - `meta_form_responses`: jsonb DEFAULT NULL
    Stores structured, immutable Meta Instant Form responses (`version`,
    `form_id`, `form_name`, `page_id`, `specialization_pool`, ad/campaign
    context, and `responses: [{ label, values }]`).
  - Existing `public.leads.notes` values are NOT modified, backfilled, split,
    or deleted. All legacy Meta leads and manual leads remain 100% intact.

## 2. Immutability & Role Safeguards
- `protect_lead_ownership()` (BEFORE UPDATE):
  - Preserves all existing protections (Meta source lock, admin-only soft
    delete/restore, non-admin ownership/assignment lock).
  - Blocks ANY non-`service_role` caller (including authenticated salespeople
    and admins) from modifying, overwriting, or clearing `meta_form_responses`.
  - Allows `service_role` (Edge Functions such as `meta-lead-webhook`) to write
    `meta_form_responses` during ingestion and 7-day manual-lead enrichment.
- `protect_lead_meta_responses_on_insert()` (BEFORE INSERT):
  - Prevents authenticated clients from inserting arbitrary `meta_form_responses`
    while allowing `service_role` to insert structured Meta responses.
*/

-- 1. Add nullable JSONB column without touching existing rows
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS meta_form_responses jsonb DEFAULT NULL;

-- 2. Update BEFORE UPDATE trigger function protect_lead_ownership()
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

-- 3. Prevent authenticated clients from forging meta_form_responses on INSERT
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

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_lead_meta_responses_insert ON public.leads;
CREATE TRIGGER protect_lead_meta_responses_insert
  BEFORE INSERT ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_lead_meta_responses_on_insert();
