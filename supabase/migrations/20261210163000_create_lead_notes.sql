/*
# Append-Only Timestamped Lead Internal Notes (`public.lead_notes`)

## Purpose
Replaces single-blob overwrites on `public.leads.notes` with an append-only,
timestamped, author-attributed notes timeline per lead.

## Schema
- `public.lead_notes`:
  - `id` (uuid, PK)
  - `lead_id` (uuid, NOT NULL, FK -> public.leads(id) ON DELETE CASCADE)
  - `author_id` (uuid, NOT NULL, DEFAULT auth.uid(), FK -> public.profiles(id))
  - `content` (text, NOT NULL, CHECK length(btrim(content)) > 0)
  - `created_at` (timestamptz, NOT NULL, DEFAULT now())

## Integrity & Security
- Does NOT modify, backfill, or delete any existing `public.leads.notes` data.
- `BEFORE INSERT` trigger enforces server-authoritative `created_at = now()`,
  trims whitespace on `content`, and forces `author_id = auth.uid()` for
  authenticated callers (preventing author or timestamp spoofing).
- RLS mirrors `public.lead_call_logs` plus soft-delete enforcement:
  - Admins can read all lead notes and insert notes on any lead.
  - Active non-admin employees can read and insert notes ONLY for non-deleted
    leads assigned to them (`l.assigned_to = auth.uid() AND l.deleted_at IS NULL`).
  - `UPDATE` and `DELETE` are permanently blocked for `authenticated`.
*/

CREATE TABLE IF NOT EXISTS public.lead_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  author_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  content text NOT NULL CHECK (length(btrim(content, E' \t\n\r\f\v')) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lead_notes_lead_created_idx
  ON public.lead_notes (lead_id, created_at DESC);

CREATE INDEX IF NOT EXISTS lead_notes_author_idx
  ON public.lead_notes (author_id);

-- Enforce server-authoritative timestamp, trimmed content, and authenticated author
CREATE OR REPLACE FUNCTION public.enforce_lead_note_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.content := btrim(COALESCE(NEW.content, ''), E' \t\n\r\f\v');
  IF length(NEW.content) = 0 THEN
    RAISE EXCEPTION 'Note content cannot be empty.';
  END IF;

  IF auth.role() <> 'service_role' THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Authentication required to add a lead note.';
    END IF;
    NEW.author_id := auth.uid();
    NEW.created_at := now();
  ELSE
    NEW.created_at := COALESCE(NEW.created_at, now());
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_lead_note_integrity ON public.lead_notes;
CREATE TRIGGER trg_enforce_lead_note_integrity
  BEFORE INSERT ON public.lead_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_lead_note_integrity();

-- Enable Row-Level Security
ALTER TABLE public.lead_notes ENABLE ROW LEVEL SECURITY;

-- Grants: append-only for authenticated (no UPDATE / DELETE grant)
GRANT SELECT, INSERT ON public.lead_notes TO authenticated;
GRANT SELECT, INSERT ON public.lead_notes TO service_role;

-- Policy: Admins can read all lead notes (including archived/deleted leads)
DROP POLICY IF EXISTS "admin read lead notes" ON public.lead_notes;
CREATE POLICY "admin read lead notes"
  ON public.lead_notes
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Policy: Active salespeople can read notes for their assigned non-deleted leads
DROP POLICY IF EXISTS "salesperson read lead notes" ON public.lead_notes;
CREATE POLICY "salesperson read lead notes"
  ON public.lead_notes
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_employee()
    AND EXISTS (
      SELECT 1 FROM public.leads l
      WHERE l.id = lead_notes.lead_id
        AND l.assigned_to = auth.uid()
        AND l.deleted_at IS NULL
    )
  );

-- Policy: Active employees can insert notes for assigned non-deleted leads (or any lead if admin)
DROP POLICY IF EXISTS "insert lead notes" ON public.lead_notes;
CREATE POLICY "insert lead notes"
  ON public.lead_notes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_employee()
    AND author_id = auth.uid()
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1 FROM public.leads l
        WHERE l.id = lead_notes.lead_id
          AND l.assigned_to = auth.uid()
          AND l.deleted_at IS NULL
      )
    )
  );

-- Policies: Append-only — block UPDATE and DELETE for authenticated users
DROP POLICY IF EXISTS "prevent update lead notes" ON public.lead_notes;
CREATE POLICY "prevent update lead notes"
  ON public.lead_notes
  FOR UPDATE
  TO authenticated
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS "prevent delete lead notes" ON public.lead_notes;
CREATE POLICY "prevent delete lead notes"
  ON public.lead_notes
  FOR DELETE
  TO authenticated
  USING (false);
