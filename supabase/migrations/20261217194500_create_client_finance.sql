/*
# Client Finance — Phase 1 Schema, Immutability, RLS & Atomic Billing RPCs

## Tables Created (Strictly Scoped to `public.clients`)
1. `public.client_retainers` — Monthly recurring retainer configuration (INR, billing day 1-31)
2. `public.client_invoices` — Monthly invoice snapshots (draft, issued, partially_paid, paid, overdue, cancelled)
3. `public.client_additional_charges` — One-time ad-hoc charges assigned to a billing month
4. `public.client_invoice_line_items` — Immutable snapshotted retainer & additional charge line items
5. `public.client_payments` — Append-only payment ledger (with auditable reversal entries)

## Security & Access Rule
- Preserves all existing `public.clients` RLS policies untouched (no broader client access for any role).
- `public.can_access_client(p_client_id)` mirrors existing client access:
  - Active Admins (`public.is_admin()`) can access all clients and their finances.
  - Active non-admin employees (`public.is_active_employee()`) can access Finance ONLY for
    clients already assigned to them (`clients.assigned_to = auth.uid()`).
- Enforced across every RLS policy AND every `SECURITY DEFINER` RPC.
*/

-- 1. Client-Access Helper (mirrors existing public.clients SELECT policy without broadening access)
CREATE OR REPLACE FUNCTION public.can_access_client(p_client_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.clients c
    WHERE c.id = p_client_id
      AND (
        public.is_admin()
        OR (public.is_active_employee() AND c.assigned_to = auth.uid())
      )
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_client(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_client(uuid) TO authenticated, service_role;

-- 2. Month-End Clamping Helper (billing day 1..31 clamped to actual month length, incl. leap years)
CREATE OR REPLACE FUNCTION public.clamp_billing_date(p_billing_month date, p_billing_day integer)
RETURNS date
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_month_start date;
  v_month_last_day integer;
  v_clamped_day integer;
BEGIN
  IF p_billing_month IS NULL THEN
    RAISE EXCEPTION 'Billing month is required.';
  END IF;
  IF p_billing_day IS NULL OR p_billing_day < 1 OR p_billing_day > 31 THEN
    RAISE EXCEPTION 'Billing day must be between 1 and 31.';
  END IF;

  v_month_start := date_trunc('month', p_billing_month)::date;
  v_month_last_day := EXTRACT(DAY FROM (v_month_start + INTERVAL '1 month' - INTERVAL '1 day'))::integer;
  v_clamped_day := LEAST(p_billing_day, v_month_last_day);

  RETURN make_date(
    EXTRACT(YEAR FROM v_month_start)::integer,
    EXTRACT(MONTH FROM v_month_start)::integer,
    v_clamped_day
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clamp_billing_date(date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clamp_billing_date(date, integer) TO authenticated, service_role;

-- 3. Sequence for unique invoice numbers
CREATE SEQUENCE IF NOT EXISTS public.client_invoice_number_seq START 1 INCREMENT 1;

-- ============================================================================
-- TABLE 1: public.client_retainers
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_retainers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  service_label text,
  monthly_fee numeric(12,2) NOT NULL CHECK (monthly_fee > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  billing_start_date date NOT NULL,
  billing_day smallint NOT NULL CHECK (billing_day BETWEEN 1 AND 31),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  paused_at timestamptz,
  ended_at timestamptz,
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS client_retainers_one_open_per_client_idx
  ON public.client_retainers (client_id)
  WHERE status IN ('active', 'paused');

CREATE INDEX IF NOT EXISTS client_retainers_client_idx
  ON public.client_retainers (client_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_client_retainers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF auth.role() <> 'service_role' THEN
      IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
      END IF;
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    NEW.currency := 'INR';
    NEW.service_label := NULLIF(btrim(COALESCE(NEW.service_label, ''), E' \t\n\r\f\v'), '');
    NEW.notes := btrim(COALESCE(NEW.notes, ''), E' \t\n\r\f\v');
    IF NEW.status = 'paused' AND NEW.paused_at IS NULL THEN
      NEW.paused_at := now();
    ELSIF NEW.status = 'ended' AND NEW.ended_at IS NULL THEN
      NEW.ended_at := now();
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE guards
  IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'Cannot reassign a retainer to another client.';
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot modify retainer audit metadata.';
  END IF;
  IF OLD.status = 'ended' THEN
    RAISE EXCEPTION 'Ended retainers are historical and cannot be modified. Create a new retainer instead.';
  END IF;

  NEW.currency := 'INR';
  NEW.service_label := NULLIF(btrim(COALESCE(NEW.service_label, ''), E' \t\n\r\f\v'), '');
  NEW.notes := btrim(COALESCE(NEW.notes, ''), E' \t\n\r\f\v');

  IF NEW.status = 'paused' AND OLD.status <> 'paused' THEN
    NEW.paused_at := now();
  ELSIF NEW.status = 'active' THEN
    NEW.paused_at := NULL;
  ELSIF NEW.status = 'ended' AND OLD.status <> 'ended' THEN
    NEW.ended_at := now();
  END IF;

  IF auth.role() <> 'service_role' THEN
    NEW.updated_by := auth.uid();
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_client_retainers ON public.client_retainers;
CREATE TRIGGER trg_guard_client_retainers
  BEFORE INSERT OR UPDATE ON public.client_retainers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_client_retainers();

-- ============================================================================
-- TABLE 2: public.client_invoices
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  retainer_id uuid REFERENCES public.client_retainers(id) ON DELETE RESTRICT,
  invoice_number text NOT NULL UNIQUE,
  billing_month date NOT NULL CHECK (EXTRACT(DAY FROM billing_month) = 1),
  invoice_date date NOT NULL,
  due_date date NOT NULL CHECK (due_date >= invoice_date),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  subtotal numeric(12,2) NOT NULL CHECK (subtotal > 0),
  total_amount numeric(12,2) NOT NULL CHECK (total_amount > 0 AND total_amount = subtotal),
  amount_paid numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0 AND amount_paid <= total_amount),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'overdue', 'cancelled')),
  issued_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS client_invoices_unique_active_month_idx
  ON public.client_invoices (client_id, billing_month)
  WHERE status <> 'cancelled';

CREATE INDEX IF NOT EXISTS client_invoices_client_month_idx
  ON public.client_invoices (client_id, billing_month DESC, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_client_invoices()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_rpc boolean := COALESCE(current_setting('app.finance_rpc', true), '') = '1';
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invoices cannot be deleted. Cancel an unpaid invoice instead.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
      RAISE EXCEPTION 'Invoices must be created via generate_client_monthly_invoice.';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE guards
  IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'Cannot reassign an invoice to another client.';
  END IF;
  IF NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
     OR NEW.billing_month IS DISTINCT FROM OLD.billing_month
     OR NEW.retainer_id IS DISTINCT FROM OLD.retainer_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Invoice identity and audit fields are immutable.';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
    -- Direct authenticated updates cannot mutate financial amounts, paid totals, or status transitions
    IF NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.amount_paid IS DISTINCT FROM OLD.amount_paid
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason THEN
      RAISE EXCEPTION 'Invoice financial totals and lifecycle status are immutable via direct update.';
    END IF;

    IF OLD.status <> 'draft' AND (
      NEW.invoice_date IS DISTINCT FROM OLD.invoice_date
      OR NEW.due_date IS DISTINCT FROM OLD.due_date
    ) THEN
      RAISE EXCEPTION 'Issued or closed invoice dates cannot be modified.';
    END IF;

    NEW.updated_by := auth.uid();
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_client_invoices ON public.client_invoices;
CREATE TRIGGER trg_guard_client_invoices
  BEFORE INSERT OR UPDATE OR DELETE ON public.client_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_client_invoices();

-- ============================================================================
-- TABLE 3: public.client_additional_charges
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_additional_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  billing_month date NOT NULL CHECK (EXTRACT(DAY FROM billing_month) = 1),
  description text NOT NULL CHECK (length(btrim(description, E' \t\n\r\f\v')) > 0),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status text NOT NULL DEFAULT 'unbilled' CHECK (status IN ('unbilled', 'billed', 'cancelled')),
  invoice_id uuid REFERENCES public.client_invoices(id) ON DELETE SET NULL,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS client_additional_charges_client_month_idx
  ON public.client_additional_charges (client_id, billing_month DESC, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_client_additional_charges()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_rpc boolean := COALESCE(current_setting('app.finance_rpc', true), '') = '1';
  v_inv_client uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Additional charges cannot be deleted. Cancel an unbilled charge instead.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.description := btrim(COALESCE(NEW.description, ''), E' \t\n\r\f\v');
    IF length(NEW.description) = 0 THEN
      RAISE EXCEPTION 'Charge description cannot be empty.';
    END IF;
    NEW.currency := 'INR';
    IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
      IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
      END IF;
      NEW.status := 'unbilled';
      NEW.invoice_id := NULL;
      NEW.created_by := auth.uid();
      NEW.updated_by := auth.uid();
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE guards
  IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
    RAISE EXCEPTION 'Cannot reassign an additional charge to another client.';
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot modify charge audit metadata.';
  END IF;

  IF NEW.invoice_id IS NOT NULL THEN
    SELECT client_id INTO v_inv_client FROM public.client_invoices WHERE id = NEW.invoice_id;
    IF v_inv_client IS NULL OR v_inv_client <> NEW.client_id THEN
      RAISE EXCEPTION 'Cross-client invoice assignment on additional charge is prohibited.';
    END IF;
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
    IF OLD.status = 'billed' THEN
      RAISE EXCEPTION 'Billed additional charges are immutable and cannot be modified.';
    END IF;
    IF OLD.status = 'cancelled' THEN
      RAISE EXCEPTION 'Cancelled additional charges cannot be modified.';
    END IF;
    IF NEW.status = 'billed' OR NEW.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'Additional charges can only be marked billed through monthly invoice generation.';
    END IF;
    NEW.description := btrim(COALESCE(NEW.description, ''), E' \t\n\r\f\v');
    IF length(NEW.description) = 0 THEN
      RAISE EXCEPTION 'Charge description cannot be empty.';
    END IF;
    NEW.updated_by := auth.uid();
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_client_additional_charges ON public.client_additional_charges;
CREATE TRIGGER trg_guard_client_additional_charges
  BEFORE INSERT OR UPDATE OR DELETE ON public.client_additional_charges
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_client_additional_charges();

-- ============================================================================
-- TABLE 4: public.client_invoice_line_items
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_invoice_line_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.client_invoices(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  item_type text NOT NULL CHECK (item_type IN ('retainer', 'additional_charge')),
  additional_charge_id uuid REFERENCES public.client_additional_charges(id) ON DELETE RESTRICT,
  description text NOT NULL CHECK (length(btrim(description, E' \t\n\r\f\v')) > 0),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS client_invoice_line_items_invoice_idx
  ON public.client_invoice_line_items (invoice_id, sort_order ASC);

CREATE OR REPLACE FUNCTION public.guard_client_invoice_line_items()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_rpc boolean := COALESCE(current_setting('app.finance_rpc', true), '') = '1';
  v_inv record;
  v_charge_client uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT id, client_id, status INTO v_inv FROM public.client_invoices WHERE id = NEW.invoice_id;
    IF v_inv IS NULL THEN
      RAISE EXCEPTION 'Invoice not found.';
    END IF;
    IF v_inv.client_id <> NEW.client_id THEN
      RAISE EXCEPTION 'Cross-client invoice line item is prohibited.';
    END IF;
    IF v_inv.status <> 'draft' THEN
      RAISE EXCEPTION 'Cannot add line items to a non-draft invoice.';
    END IF;
    IF NEW.additional_charge_id IS NOT NULL THEN
      SELECT client_id INTO v_charge_client FROM public.client_additional_charges WHERE id = NEW.additional_charge_id;
      IF v_charge_client IS NULL OR v_charge_client <> NEW.client_id THEN
        RAISE EXCEPTION 'Cross-client additional charge reference is prohibited.';
      END IF;
    END IF;
    IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
      RAISE EXCEPTION 'Invoice line items must be created via generate_client_monthly_invoice.';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE or DELETE
  SELECT status INTO v_inv FROM public.client_invoices WHERE id = OLD.invoice_id;
  IF v_inv IS NOT NULL AND v_inv.status <> 'draft' THEN
    RAISE EXCEPTION 'Line items on issued or closed invoices are immutable.';
  END IF;
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
    RAISE EXCEPTION 'Invoice line items cannot be modified directly.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_client_invoice_line_items ON public.client_invoice_line_items;
CREATE TRIGGER trg_guard_client_invoice_line_items
  BEFORE INSERT OR UPDATE OR DELETE ON public.client_invoice_line_items
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_client_invoice_line_items();

-- ============================================================================
-- TABLE 5: public.client_payments (Append-Only Ledger)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.client_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES public.client_invoices(id) ON DELETE RESTRICT,
  payment_date date NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount <> 0),
  entry_type text NOT NULL DEFAULT 'payment' CHECK (entry_type IN ('payment', 'reversal')),
  reverses_payment_id uuid UNIQUE REFERENCES public.client_payments(id) ON DELETE RESTRICT,
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  payment_method text NOT NULL CHECK (payment_method IN ('upi', 'bank_transfer', 'card', 'cash', 'cheque', 'other')),
  transaction_ref text,
  notes text NOT NULL DEFAULT '',
  recorded_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT client_payments_entry_sign_check CHECK (
    (entry_type = 'payment' AND amount > 0 AND reverses_payment_id IS NULL)
    OR (entry_type = 'reversal' AND amount < 0 AND reverses_payment_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS client_payments_client_date_idx
  ON public.client_payments (client_id, payment_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS client_payments_invoice_idx
  ON public.client_payments (invoice_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_client_payments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_rpc boolean := COALESCE(current_setting('app.finance_rpc', true), '') = '1';
  v_inv_client uuid;
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recorded payments are append-only and cannot be modified or deleted. Record an auditable reversal instead.';
  END IF;

  SELECT client_id INTO v_inv_client FROM public.client_invoices WHERE id = NEW.invoice_id;
  IF v_inv_client IS NULL OR v_inv_client <> NEW.client_id THEN
    RAISE EXCEPTION 'Cross-client payment association is prohibited.';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT v_is_rpc THEN
    RAISE EXCEPTION 'Payments must be recorded via record_client_payment or reverse_client_payment.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_client_payments ON public.client_payments;
CREATE TRIGGER trg_guard_client_payments
  BEFORE INSERT OR UPDATE OR DELETE ON public.client_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_client_payments();

-- ============================================================================
-- ROW-LEVEL SECURITY (All 5 Tables Strictly Enforced via can_access_client)
-- ============================================================================
ALTER TABLE public.client_retainers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_additional_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_invoice_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_payments ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.client_retainers TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.client_additional_charges TO authenticated;
GRANT SELECT, UPDATE ON public.client_invoices TO authenticated;
GRANT SELECT ON public.client_invoice_line_items TO authenticated;
GRANT SELECT ON public.client_payments TO authenticated;

GRANT SELECT, INSERT, UPDATE ON public.client_retainers TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.client_additional_charges TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.client_invoices TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.client_invoice_line_items TO service_role;
GRANT SELECT, INSERT ON public.client_payments TO service_role;

-- client_retainers policies
DROP POLICY IF EXISTS "authorized read client retainers" ON public.client_retainers;
CREATE POLICY "authorized read client retainers"
  ON public.client_retainers FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));

DROP POLICY IF EXISTS "authorized insert client retainers" ON public.client_retainers;
CREATE POLICY "authorized insert client retainers"
  ON public.client_retainers FOR INSERT TO authenticated
  WITH CHECK (public.can_access_client(client_id) AND created_by = auth.uid());

DROP POLICY IF EXISTS "authorized update client retainers" ON public.client_retainers;
CREATE POLICY "authorized update client retainers"
  ON public.client_retainers FOR UPDATE TO authenticated
  USING (public.can_access_client(client_id))
  WITH CHECK (public.can_access_client(client_id));

DROP POLICY IF EXISTS "prevent delete client retainers" ON public.client_retainers;
CREATE POLICY "prevent delete client retainers"
  ON public.client_retainers FOR DELETE TO authenticated
  USING (false);

-- client_additional_charges policies
DROP POLICY IF EXISTS "authorized read client additional charges" ON public.client_additional_charges;
CREATE POLICY "authorized read client additional charges"
  ON public.client_additional_charges FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));

DROP POLICY IF EXISTS "authorized insert client additional charges" ON public.client_additional_charges;
CREATE POLICY "authorized insert client additional charges"
  ON public.client_additional_charges FOR INSERT TO authenticated
  WITH CHECK (public.can_access_client(client_id) AND created_by = auth.uid());

DROP POLICY IF EXISTS "authorized update client additional charges" ON public.client_additional_charges;
CREATE POLICY "authorized update client additional charges"
  ON public.client_additional_charges FOR UPDATE TO authenticated
  USING (public.can_access_client(client_id))
  WITH CHECK (public.can_access_client(client_id));

DROP POLICY IF EXISTS "prevent delete client additional charges" ON public.client_additional_charges;
CREATE POLICY "prevent delete client additional charges"
  ON public.client_additional_charges FOR DELETE TO authenticated
  USING (false);

-- client_invoices policies
DROP POLICY IF EXISTS "authorized read client invoices" ON public.client_invoices;
CREATE POLICY "authorized read client invoices"
  ON public.client_invoices FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));

DROP POLICY IF EXISTS "authorized update client invoice notes" ON public.client_invoices;
CREATE POLICY "authorized update client invoice notes"
  ON public.client_invoices FOR UPDATE TO authenticated
  USING (public.can_access_client(client_id))
  WITH CHECK (public.can_access_client(client_id));

DROP POLICY IF EXISTS "prevent delete client invoices" ON public.client_invoices;
CREATE POLICY "prevent delete client invoices"
  ON public.client_invoices FOR DELETE TO authenticated
  USING (false);

-- client_invoice_line_items policies
DROP POLICY IF EXISTS "authorized read client invoice line items" ON public.client_invoice_line_items;
CREATE POLICY "authorized read client invoice line items"
  ON public.client_invoice_line_items FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));

-- client_payments policies (append-only via RPC)
DROP POLICY IF EXISTS "authorized read client payments" ON public.client_payments;
CREATE POLICY "authorized read client payments"
  ON public.client_payments FOR SELECT TO authenticated
  USING (public.can_access_client(client_id));

DROP POLICY IF EXISTS "prevent update client payments" ON public.client_payments;
CREATE POLICY "prevent update client payments"
  ON public.client_payments FOR UPDATE TO authenticated
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS "prevent delete client payments" ON public.client_payments;
CREATE POLICY "prevent delete client payments"
  ON public.client_payments FOR DELETE TO authenticated
  USING (false);

-- ============================================================================
-- ATOMIC RPC 1: generate_client_monthly_invoice
-- ============================================================================
CREATE OR REPLACE FUNCTION public.generate_client_monthly_invoice(
  p_client_id uuid,
  p_billing_month date,
  p_notes text DEFAULT ''
)
RETURNS public.client_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id uuid;
  v_month_start date;
  v_month_end date;
  v_retainer public.client_retainers%ROWTYPE;
  v_include_retainer boolean := false;
  v_billing_day integer := 1;
  v_invoice_date date;
  v_due_date date;
  v_subtotal numeric(12,2) := 0;
  v_charges_sum numeric(12,2) := 0;
  v_charges_count integer := 0;
  v_invoice_number text;
  v_invoice public.client_invoices%ROWTYPE;
  v_sort integer := 0;
  v_charge record;
  v_locked_charge_ids uuid[] := '{}';
BEGIN
  v_actor_id := auth.uid();
  IF auth.role() <> 'service_role' THEN
    IF v_actor_id IS NULL OR NOT public.can_access_client(p_client_id) THEN
      RAISE EXCEPTION 'Not authorized to manage finance for this client.';
    END IF;
  ELSE
    SELECT created_by INTO v_actor_id FROM public.clients WHERE id = p_client_id;
  END IF;

  IF p_billing_month IS NULL THEN
    RAISE EXCEPTION 'Billing month is required.';
  END IF;

  v_month_start := date_trunc('month', p_billing_month)::date;
  v_month_end := (v_month_start + INTERVAL '1 month' - INTERVAL '1 day')::date;

  -- Serialize concurrent invoice generation attempts for the same (client, month)
  PERFORM pg_advisory_xact_lock(hashtext('client_invoice:' || p_client_id::text || ':' || v_month_start::text));

  IF EXISTS (
    SELECT 1
    FROM public.client_invoices
    WHERE client_id = p_client_id
      AND billing_month = v_month_start
      AND status <> 'cancelled'
  ) THEN
    RAISE EXCEPTION 'An active invoice already exists for this client and billing month.';
  END IF;

  -- Check open retainer (active or paused)
  SELECT * INTO v_retainer
  FROM public.client_retainers
  WHERE client_id = p_client_id
    AND status IN ('active', 'paused')
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_retainer.id IS NOT NULL THEN
    v_billing_day := v_retainer.billing_day;
    IF v_retainer.status = 'active' AND v_retainer.billing_start_date <= v_month_end THEN
      v_include_retainer := true;
      v_subtotal := v_subtotal + v_retainer.monthly_fee;
    END IF;
  END IF;

  -- Lock all eligible unbilled additional charges for this client & billing month
  -- BEFORE summing so concurrent edits/cancellations cannot diverge from line items,
  -- and capture exact locked IDs so later concurrent inserts stay cleanly unbilled.
  FOR v_charge IN
    SELECT *
    FROM public.client_additional_charges
    WHERE client_id = p_client_id
      AND billing_month = v_month_start
      AND status = 'unbilled'
    ORDER BY created_at ASC
    FOR UPDATE
  LOOP
    v_locked_charge_ids := array_append(v_locked_charge_ids, v_charge.id);
    v_charges_sum := v_charges_sum + v_charge.amount;
    v_charges_count := v_charges_count + 1;
  END LOOP;

  v_subtotal := v_subtotal + v_charges_sum;

  IF NOT v_include_retainer AND v_charges_count = 0 THEN
    RAISE EXCEPTION 'No active retainer or unbilled additional charges found for this billing month.';
  END IF;

  -- Use month-end clamped billing day for due date; invoice_date is clamped date (or today if earlier)
  v_due_date := public.clamp_billing_date(v_month_start, v_billing_day);
  v_invoice_date := LEAST(CURRENT_DATE, v_due_date);

  v_invoice_number := 'TM-' || to_char(v_month_start, 'YYYYMM') || '-' ||
    lpad(nextval('public.client_invoice_number_seq')::text, 4, '0');

  PERFORM set_config('app.finance_rpc', '1', true);

  INSERT INTO public.client_invoices (
    client_id,
    retainer_id,
    invoice_number,
    billing_month,
    invoice_date,
    due_date,
    currency,
    subtotal,
    total_amount,
    amount_paid,
    status,
    notes,
    created_by,
    updated_by
  ) VALUES (
    p_client_id,
    CASE WHEN v_include_retainer THEN v_retainer.id ELSE NULL END,
    v_invoice_number,
    v_month_start,
    v_invoice_date,
    v_due_date,
    'INR',
    v_subtotal,
    v_subtotal,
    0,
    'draft',
    btrim(COALESCE(p_notes, ''), E' \t\n\r\f\v'),
    v_actor_id,
    v_actor_id
  )
  RETURNING * INTO v_invoice;

  -- Snapshot retainer line item
  IF v_include_retainer THEN
    v_sort := v_sort + 1;
    INSERT INTO public.client_invoice_line_items (
      invoice_id,
      client_id,
      item_type,
      additional_charge_id,
      description,
      amount,
      sort_order
    ) VALUES (
      v_invoice.id,
      p_client_id,
      'retainer',
      NULL,
      COALESCE(v_retainer.service_label, 'Monthly Retainer') || ' (' || to_char(v_month_start, 'Mon YYYY') || ')',
      v_retainer.monthly_fee,
      v_sort
    );
  END IF;

  -- Snapshot and bill the exact set of locked additional charges counted in v_subtotal
  IF v_charges_count > 0 THEN
    FOR v_charge IN
      SELECT *
      FROM public.client_additional_charges
      WHERE id = ANY(v_locked_charge_ids)
      ORDER BY created_at ASC
    LOOP
      v_sort := v_sort + 1;
      INSERT INTO public.client_invoice_line_items (
        invoice_id,
        client_id,
        item_type,
        additional_charge_id,
        description,
        amount,
        sort_order
      ) VALUES (
        v_invoice.id,
        p_client_id,
        'additional_charge',
        v_charge.id,
        v_charge.description,
        v_charge.amount,
        v_sort
      );

      UPDATE public.client_additional_charges
      SET status = 'billed',
          invoice_id = v_invoice.id,
          updated_by = v_actor_id,
          updated_at = now()
      WHERE id = v_charge.id;
    END LOOP;
  END IF;

  RETURN v_invoice;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_client_monthly_invoice(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_client_monthly_invoice(uuid, date, text) TO authenticated, service_role;

-- ============================================================================
-- ATOMIC RPC 2: issue_client_invoice
-- ============================================================================
CREATE OR REPLACE FUNCTION public.issue_client_invoice(p_invoice_id uuid)
RETURNS public.client_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.client_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_inv
  FROM public.client_invoices
  WHERE id = p_invoice_id
  FOR UPDATE;

  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  IF auth.role() <> 'service_role' AND NOT public.can_access_client(v_inv.client_id) THEN
    RAISE EXCEPTION 'Not authorized to issue this invoice.';
  END IF;

  IF v_inv.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft invoices can be issued.';
  END IF;

  PERFORM set_config('app.finance_rpc', '1', true);

  UPDATE public.client_invoices
  SET status = 'issued',
      issued_at = now(),
      updated_by = COALESCE(auth.uid(), v_inv.updated_by),
      updated_at = now()
  WHERE id = p_invoice_id
  RETURNING * INTO v_inv;

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_client_invoice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.issue_client_invoice(uuid) TO authenticated, service_role;

-- ============================================================================
-- ATOMIC RPC 3: cancel_client_invoice
-- ============================================================================
CREATE OR REPLACE FUNCTION public.cancel_client_invoice(
  p_invoice_id uuid,
  p_reason text DEFAULT '',
  p_cancel_charges boolean DEFAULT false
)
RETURNS public.client_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.client_invoices%ROWTYPE;
  v_actor_id uuid;
BEGIN
  SELECT * INTO v_inv
  FROM public.client_invoices
  WHERE id = p_invoice_id
  FOR UPDATE;

  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  IF auth.role() <> 'service_role' AND NOT public.can_access_client(v_inv.client_id) THEN
    RAISE EXCEPTION 'Not authorized to cancel this invoice.';
  END IF;

  IF v_inv.status = 'cancelled' THEN
    RAISE EXCEPTION 'Invoice is already cancelled.';
  END IF;

  IF v_inv.amount_paid > 0 OR EXISTS (
    SELECT 1 FROM public.client_payments WHERE invoice_id = p_invoice_id
  ) THEN
    RAISE EXCEPTION 'Cannot cancel an invoice that has recorded payments.';
  END IF;

  v_actor_id := COALESCE(auth.uid(), v_inv.updated_by);
  PERFORM set_config('app.finance_rpc', '1', true);

  UPDATE public.client_invoices
  SET status = 'cancelled',
      cancelled_at = now(),
      cancel_reason = NULLIF(btrim(COALESCE(p_reason, ''), E' \t\n\r\f\v'), ''),
      updated_by = v_actor_id,
      updated_at = now()
  WHERE id = p_invoice_id
  RETURNING * INTO v_inv;

  -- Release linked additional charges back to unbilled unless caller explicitly cancels them too
  UPDATE public.client_additional_charges
  SET status = CASE WHEN p_cancel_charges THEN 'cancelled' ELSE 'unbilled' END,
      invoice_id = NULL,
      updated_by = v_actor_id,
      updated_at = now()
  WHERE invoice_id = p_invoice_id
    AND client_id = v_inv.client_id;

  RETURN v_inv;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_client_invoice(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_client_invoice(uuid, text, boolean) TO authenticated, service_role;

-- ============================================================================
-- ATOMIC RPC 4: record_client_payment
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_client_payment(
  p_invoice_id uuid,
  p_amount numeric,
  p_payment_date date,
  p_payment_method text,
  p_transaction_ref text DEFAULT NULL,
  p_notes text DEFAULT ''
)
RETURNS public.client_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv public.client_invoices%ROWTYPE;
  v_remaining numeric(12,2);
  v_new_paid numeric(12,2);
  v_actor_id uuid;
  v_payment public.client_payments%ROWTYPE;
BEGIN
  SELECT * INTO v_inv
  FROM public.client_invoices
  WHERE id = p_invoice_id
  FOR UPDATE;

  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Invoice not found.';
  END IF;

  v_actor_id := auth.uid();
  IF auth.role() <> 'service_role' THEN
    IF v_actor_id IS NULL OR NOT public.can_access_client(v_inv.client_id) THEN
      RAISE EXCEPTION 'Not authorized to record payments for this client.';
    END IF;
  ELSE
    v_actor_id := v_inv.created_by;
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;

  IF p_payment_date IS NULL THEN
    RAISE EXCEPTION 'Payment date is required.';
  END IF;

  IF v_inv.status = 'draft' THEN
    RAISE EXCEPTION 'Cannot record payment against a draft invoice. Issue the invoice first.';
  END IF;
  IF v_inv.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot record payment against a cancelled invoice.';
  END IF;
  IF v_inv.status = 'paid' THEN
    RAISE EXCEPTION 'This invoice is already fully paid.';
  END IF;

  v_remaining := v_inv.total_amount - v_inv.amount_paid;
  IF p_amount > v_remaining THEN
    RAISE EXCEPTION 'Payment amount (₹%) exceeds remaining balance (₹%).', p_amount, v_remaining;
  END IF;

  PERFORM set_config('app.finance_rpc', '1', true);

  INSERT INTO public.client_payments (
    client_id,
    invoice_id,
    payment_date,
    amount,
    entry_type,
    reverses_payment_id,
    currency,
    payment_method,
    transaction_ref,
    notes,
    recorded_by
  ) VALUES (
    v_inv.client_id,
    v_inv.id,
    p_payment_date,
    p_amount,
    'payment',
    NULL,
    'INR',
    p_payment_method,
    NULLIF(btrim(COALESCE(p_transaction_ref, ''), E' \t\n\r\f\v'), ''),
    btrim(COALESCE(p_notes, ''), E' \t\n\r\f\v'),
    v_actor_id
  )
  RETURNING * INTO v_payment;

  v_new_paid := v_inv.amount_paid + p_amount;

  UPDATE public.client_invoices
  SET amount_paid = v_new_paid,
      status = CASE WHEN v_new_paid = v_inv.total_amount THEN 'paid' ELSE 'partially_paid' END,
      updated_by = v_actor_id,
      updated_at = now()
  WHERE id = v_inv.id;

  RETURN v_payment;
END;
$$;

REVOKE ALL ON FUNCTION public.record_client_payment(uuid, numeric, date, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_client_payment(uuid, numeric, date, text, text, text) TO authenticated, service_role;

-- ============================================================================
-- ATOMIC RPC 5: reverse_client_payment (Auditable Reversal — Append-Only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.reverse_client_payment(
  p_payment_id uuid,
  p_reason text
)
RETURNS public.client_payments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_orig public.client_payments%ROWTYPE;
  v_inv public.client_invoices%ROWTYPE;
  v_new_paid numeric(12,2);
  v_actor_id uuid;
  v_clean_reason text;
  v_reversal public.client_payments%ROWTYPE;
BEGIN
  v_clean_reason := btrim(COALESCE(p_reason, ''), E' \t\n\r\f\v');
  IF length(v_clean_reason) = 0 THEN
    RAISE EXCEPTION 'A reversal reason is required.';
  END IF;

  SELECT * INTO v_orig
  FROM public.client_payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF v_orig.id IS NULL THEN
    RAISE EXCEPTION 'Payment not found.';
  END IF;

  IF v_orig.entry_type <> 'payment' THEN
    RAISE EXCEPTION 'Only original payment entries can be reversed.';
  END IF;

  v_actor_id := auth.uid();
  IF auth.role() <> 'service_role' THEN
    IF v_actor_id IS NULL OR NOT public.can_access_client(v_orig.client_id) THEN
      RAISE EXCEPTION 'Not authorized to reverse payments for this client.';
    END IF;
  ELSE
    v_actor_id := v_orig.recorded_by;
  END IF;

  IF EXISTS (SELECT 1 FROM public.client_payments WHERE reverses_payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'This payment has already been reversed.';
  END IF;

  SELECT * INTO v_inv
  FROM public.client_invoices
  WHERE id = v_orig.invoice_id
  FOR UPDATE;

  PERFORM set_config('app.finance_rpc', '1', true);

  INSERT INTO public.client_payments (
    client_id,
    invoice_id,
    payment_date,
    amount,
    entry_type,
    reverses_payment_id,
    currency,
    payment_method,
    transaction_ref,
    notes,
    recorded_by
  ) VALUES (
    v_orig.client_id,
    v_orig.invoice_id,
    CURRENT_DATE,
    -v_orig.amount,
    'reversal',
    v_orig.id,
    'INR',
    v_orig.payment_method,
    v_orig.transaction_ref,
    'Reversal: ' || v_clean_reason,
    v_actor_id
  )
  RETURNING * INTO v_reversal;

  v_new_paid := GREATEST(0, v_inv.amount_paid - v_orig.amount);

  UPDATE public.client_invoices
  SET amount_paid = v_new_paid,
      status = CASE
        WHEN v_new_paid = 0 THEN 'issued'
        WHEN v_new_paid < v_inv.total_amount THEN 'partially_paid'
        ELSE 'paid'
      END,
      updated_by = v_actor_id,
      updated_at = now()
  WHERE id = v_inv.id;

  RETURN v_reversal;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_client_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_client_payment(uuid, text) TO authenticated, service_role;
