import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  FileText,
  IndianRupee,
  PauseCircle,
  PlayCircle,
  Plus,
  Receipt,
  RotateCcw,
  StopCircle,
  Wallet,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { ClientProfile, ClientRecord } from '@/components/clients/ClientsView';
import {
  canCancelClientInvoice,
  clampBillingDate,
  computeClientFinanceSummary,
  formatBillingMonth,
  formatINR,
  formatShortDate,
  getCurrentBillingMonthValue,
  getEffectiveInvoiceStatus,
  getInvoiceRemainingBalance,
  INVOICE_STATUS_LABELS,
  normalizeBillingMonthInput,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_OPTIONS,
  RETAINER_STATUS_LABELS,
  validateAdditionalChargeInput,
  validatePaymentInput,
  validateRetainerInput,
  type ClientAdditionalCharge,
  type ClientInvoice,
  type ClientInvoiceLineItem,
  type ClientPayment,
  type ClientRetainer,
  type PaymentMethod,
} from '@/lib/clientFinance';
import '@/styles/client-finance.css';

type ClientFinanceTabProps = {
  client: ClientRecord;
  profiles: ClientProfile[];
  friendlyError: () => string;
  onBusyChange?: (busy: boolean) => void;
};

function getTodayIso(): string {
  return new Date().toLocaleDateString('en-CA');
}

export function ClientFinanceTab({
  client,
  profiles,
  friendlyError,
  onBusyChange,
}: ClientFinanceTabProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  // Client-scoped finance records
  const [retainers, setRetainers] = useState<ClientRetainer[]>([]);
  const [charges, setCharges] = useState<ClientAdditionalCharge[]>([]);
  const [invoices, setInvoices] = useState<ClientInvoice[]>([]);
  const [lineItems, setLineItems] = useState<ClientInvoiceLineItem[]>([]);
  const [payments, setPayments] = useState<ClientPayment[]>([]);

  // Retainer form state
  const [showRetainerForm, setShowRetainerForm] = useState(false);
  const [confirmingEndRetainer, setConfirmingEndRetainer] = useState(false);
  const [editingRetainerId, setEditingRetainerId] = useState<string | null>(null);
  const [retainerFee, setRetainerFee] = useState('');
  const [retainerStartDate, setRetainerStartDate] = useState(getTodayIso);
  const [retainerBillingDay, setRetainerBillingDay] = useState('1');
  const [retainerServiceLabel, setRetainerServiceLabel] = useState(client.service || '');
  const [retainerNotes, setRetainerNotes] = useState('');

  // Additional charge form state
  const [showChargeForm, setShowChargeForm] = useState(false);
  const [chargeDesc, setChargeDesc] = useState('');
  const [chargeAmount, setChargeAmount] = useState('');
  const [chargeMonth, setChargeMonth] = useState(() => getCurrentBillingMonthValue());

  // Invoice generation state
  const [invoiceMonth, setInvoiceMonth] = useState(() => getCurrentBillingMonthValue());
  const [expandedInvoiceId, setExpandedInvoiceId] = useState<string | null>(null);

  // Invoice cancel state
  const [cancellingInvoiceId, setCancellingInvoiceId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelLinkedCharges, setCancelLinkedCharges] = useState(false);

  // Payment recording state
  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(getTodayIso);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('upi');
  const [paymentRef, setPaymentRef] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');

  // Payment reversal state
  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const loadFinanceData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [retRes, chargeRes, invRes, lineRes, payRes] = await Promise.all([
        supabase
          .from('client_retainers')
          .select('*')
          .eq('client_id', client.id)
          .order('created_at', { ascending: false }),
        supabase
          .from('client_additional_charges')
          .select('*')
          .eq('client_id', client.id)
          .order('billing_month', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('client_invoices')
          .select('*')
          .eq('client_id', client.id)
          .order('billing_month', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('client_invoice_line_items')
          .select('*')
          .eq('client_id', client.id)
          .order('sort_order', { ascending: true }),
        supabase
          .from('client_payments')
          .select('*')
          .eq('client_id', client.id)
          .order('payment_date', { ascending: false })
          .order('created_at', { ascending: false }),
      ]);

      const firstErr = retRes.error || chargeRes.error || invRes.error || lineRes.error || payRes.error;
      if (firstErr) {
        setLoadError(firstErr.message || friendlyError());
      } else {
        setRetainers((retRes.data ?? []) as ClientRetainer[]);
        setCharges((chargeRes.data ?? []) as ClientAdditionalCharge[]);
        setInvoices((invRes.data ?? []) as ClientInvoice[]);
        setLineItems((lineRes.data ?? []) as ClientInvoiceLineItem[]);
        setPayments((payRes.data ?? []) as ClientPayment[]);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setLoading(false);
    }
  }, [client.id, friendlyError]);

  useEffect(() => {
    loadFinanceData();
  }, [loadFinanceData]);

  const summary = useMemo(
    () => computeClientFinanceSummary(retainers, invoices),
    [retainers, invoices],
  );

  const openRetainer = summary.openRetainer;
  const endedRetainers = useMemo(
    () => retainers.filter((r) => r.status === 'ended'),
    [retainers],
  );

  const lineItemsByInvoice = useMemo(() => {
    const map = new Map<string, ClientInvoiceLineItem[]>();
    for (const item of lineItems) {
      const list = map.get(item.invoice_id) ?? [];
      list.push(item);
      map.set(item.invoice_id, list);
    }
    return map;
  }, [lineItems]);

  const reversedPaymentIds = useMemo(() => {
    const set = new Set<string>();
    for (const p of payments) {
      if (p.entry_type === 'reversal' && p.reverses_payment_id) {
        set.add(p.reverses_payment_id);
      }
    }
    return set;
  }, [payments]);

  const invoiceNumberById = useMemo(() => {
    const map = new Map<string, string>();
    for (const inv of invoices) {
      map.set(inv.id, inv.invoice_number);
    }
    return map;
  }, [invoices]);

  const profileName = (id: string | null | undefined) =>
    profiles.find((p) => p.id === id)?.full_name || 'Team member';

  const clearFeedback = () => {
    setActionError('');
    setActionSuccess('');
  };

  // =========================================================================
  // RETAINER HANDLERS
  // =========================================================================
  const openCreateRetainer = () => {
    clearFeedback();
    setEditingRetainerId(null);
    setRetainerFee('');
    setRetainerStartDate(getTodayIso());
    setRetainerBillingDay('1');
    setRetainerServiceLabel(client.service && client.service !== 'Not specified' ? client.service : '');
    setRetainerNotes('');
    setShowRetainerForm(true);
  };

  const openEditRetainer = (retainer: ClientRetainer) => {
    clearFeedback();
    setConfirmingEndRetainer(false);
    setEditingRetainerId(retainer.id);
    setRetainerFee(String(retainer.monthly_fee));
    setRetainerStartDate(retainer.billing_start_date);
    setRetainerBillingDay(String(retainer.billing_day));
    setRetainerServiceLabel(retainer.service_label || '');
    setRetainerNotes(retainer.notes || '');
    setShowRetainerForm(true);
  };

  const handleSaveRetainer = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const validationErr = validateRetainerInput({
      monthlyFee: retainerFee,
      billingStartDate: retainerStartDate,
      billingDay: retainerBillingDay,
    });
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    setBusy(true);
    try {
      const payload = {
        monthly_fee: Number(retainerFee),
        billing_start_date: retainerStartDate,
        billing_day: Number(retainerBillingDay),
        service_label: retainerServiceLabel.trim() || null,
        notes: retainerNotes.trim(),
      };

      const { error } = editingRetainerId
        ? await supabase
            .from('client_retainers')
            .update(payload)
            .eq('id', editingRetainerId)
            .eq('client_id', client.id)
        : await supabase.from('client_retainers').insert({
            ...payload,
            client_id: client.id,
            status: 'active',
          });

      if (error) throw new Error(error.message);
      setShowRetainerForm(false);
      setEditingRetainerId(null);
      setActionSuccess(
        editingRetainerId
          ? 'Retainer updated. Future invoices will use the new configuration.'
          : 'Monthly retainer configured.',
      );
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  const handleRetainerStatusChange = async (
    retainer: ClientRetainer,
    nextStatus: 'active' | 'paused' | 'ended',
  ) => {
    clearFeedback();
    setConfirmingEndRetainer(false);
    setBusy(true);
    try {
      const { error } = await supabase
        .from('client_retainers')
        .update({ status: nextStatus })
        .eq('id', retainer.id)
        .eq('client_id', client.id);
      if (error) throw new Error(error.message);
      setActionSuccess(
        nextStatus === 'paused'
          ? 'Retainer paused. Recurring fees will be skipped on new invoices until resumed.'
          : nextStatus === 'active'
            ? 'Retainer resumed.'
            : 'Retainer ended and archived in history.',
      );
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // ADDITIONAL CHARGE HANDLERS
  // =========================================================================
  const handleAddCharge = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const validationErr = validateAdditionalChargeInput({
      description: chargeDesc,
      amount: chargeAmount,
      billingMonth: chargeMonth,
    });
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    const normalizedMonth = normalizeBillingMonthInput(chargeMonth)!;
    setBusy(true);
    try {
      const { error } = await supabase.from('client_additional_charges').insert({
        client_id: client.id,
        billing_month: normalizedMonth,
        description: chargeDesc.trim(),
        amount: Number(chargeAmount),
      });
      if (error) throw new Error(error.message);
      setChargeDesc('');
      setChargeAmount('');
      setShowChargeForm(false);
      setActionSuccess(`Additional charge added for ${formatBillingMonth(normalizedMonth)}.`);
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  const handleCancelCharge = async (charge: ClientAdditionalCharge) => {
    clearFeedback();
    setBusy(true);
    try {
      const { error } = await supabase
        .from('client_additional_charges')
        .update({ status: 'cancelled' })
        .eq('id', charge.id)
        .eq('client_id', client.id);
      if (error) throw new Error(error.message);
      setActionSuccess('Unbilled charge cancelled.');
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // INVOICE HANDLERS (Atomic RPCs)
  // =========================================================================
  const handleGenerateInvoice = async () => {
    clearFeedback();
    const normalizedMonth = normalizeBillingMonthInput(invoiceMonth);
    if (!normalizedMonth) {
      setActionError('Please select a valid billing month.');
      return;
    }

    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('generate_client_monthly_invoice', {
        p_client_id: client.id,
        p_billing_month: normalizedMonth,
        p_notes: '',
      });
      if (error) throw new Error(error.message);
      const created = data as ClientInvoice | null;
      if (created?.id) setExpandedInvoiceId(created.id);
      setActionSuccess(
        `Draft invoice ${created?.invoice_number || ''} generated for ${formatBillingMonth(normalizedMonth)}.`,
      );
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  const handleIssueInvoice = async (invoice: ClientInvoice) => {
    clearFeedback();
    setBusy(true);
    try {
      const { error } = await supabase.rpc('issue_client_invoice', {
        p_invoice_id: invoice.id,
      });
      if (error) throw new Error(error.message);
      setActionSuccess(`Invoice ${invoice.invoice_number} issued. Amounts and line items are now locked.`);
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelInvoice = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancellingInvoiceId) return;
    clearFeedback();
    setBusy(true);
    try {
      const { error } = await supabase.rpc('cancel_client_invoice', {
        p_invoice_id: cancellingInvoiceId,
        p_reason: cancelReason.trim(),
        p_cancel_charges: cancelLinkedCharges,
      });
      if (error) throw new Error(error.message);
      setCancellingInvoiceId(null);
      setCancelReason('');
      setCancelLinkedCharges(false);
      setActionSuccess('Invoice cancelled.');
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // PAYMENT HANDLERS (Atomic Append-Only RPCs)
  // =========================================================================
  const openRecordPayment = (invoice: ClientInvoice) => {
    clearFeedback();
    const remaining = getInvoiceRemainingBalance(invoice);
    setPayingInvoiceId(invoice.id);
    setPaymentAmount(String(remaining));
    setPaymentDate(getTodayIso());
    setPaymentMethod('upi');
    setPaymentRef('');
    setPaymentNotes('');
  };

  const handleRecordPayment = async (e: FormEvent, invoice: ClientInvoice) => {
    e.preventDefault();
    clearFeedback();
    const remaining = getInvoiceRemainingBalance(invoice);
    const validationErr = validatePaymentInput({
      amount: paymentAmount,
      paymentDate,
      remainingBalance: remaining,
    });
    if (validationErr) {
      setActionError(validationErr);
      return;
    }

    setBusy(true);
    try {
      const { error } = await supabase.rpc('record_client_payment', {
        p_invoice_id: invoice.id,
        p_amount: Number(paymentAmount),
        p_payment_date: paymentDate,
        p_payment_method: paymentMethod,
        p_transaction_ref: paymentRef.trim() || null,
        p_notes: paymentNotes.trim(),
      });
      if (error) throw new Error(error.message);
      setPayingInvoiceId(null);
      setActionSuccess(`Payment of ${formatINR(Number(paymentAmount))} recorded against ${invoice.invoice_number}.`);
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReversePayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!reversingPaymentId) return;
    if (!reversalReason.trim()) {
      setActionError('Please enter a reason for reversing this payment.');
      return;
    }
    clearFeedback();
    setBusy(true);
    try {
      const { error } = await supabase.rpc('reverse_client_payment', {
        p_payment_id: reversingPaymentId,
        p_reason: reversalReason.trim(),
      });
      if (error) throw new Error(error.message);
      setReversingPaymentId(null);
      setReversalReason('');
      setActionSuccess('Auditable payment reversal recorded.');
      await loadFinanceData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : friendlyError());
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="crm-client-finance-state">
        <p>Loading client finance…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="crm-client-finance-state error" role="alert">
        <CircleAlert size={18} aria-hidden="true" />
        <p>{loadError}</p>
        <button type="button" className="crm-clients-secondary-btn" onClick={loadFinanceData}>
          <RotateCcw size={14} />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const clampedPreview =
    openRetainer && invoiceMonth
      ? (() => {
          try {
            return clampBillingDate(invoiceMonth, openRetainer.billing_day);
          } catch {
            return null;
          }
        })()
      : null;

  return (
    <div className="crm-client-finance">
      {actionError && (
        <div className="crm-client-finance-banner error" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}
      {actionSuccess && (
        <div className="crm-client-finance-banner success" role="status">
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* A. Finance Summary */}
      <section className="crm-client-finance-summary" aria-label="Finance summary">
        <div className="crm-client-finance-kpi">
          <span className="crm-client-finance-kpi-label">Monthly retainer</span>
          <strong className="crm-client-finance-kpi-value">
            {summary.activeRetainerFee !== null ? formatINR(summary.activeRetainerFee) : 'Not set'}
          </strong>
          <span className="crm-client-finance-kpi-sub">
            {summary.retainerStatus ? RETAINER_STATUS_LABELS[summary.retainerStatus] : 'No active plan'}
          </span>
        </div>

        <div className="crm-client-finance-kpi">
          <span className="crm-client-finance-kpi-label">Total billed</span>
          <strong className="crm-client-finance-kpi-value">{formatINR(summary.totalBilled)}</strong>
          <span className="crm-client-finance-kpi-sub">Issued invoices</span>
        </div>

        <div className="crm-client-finance-kpi">
          <span className="crm-client-finance-kpi-label">Total received</span>
          <strong className="crm-client-finance-kpi-value tone-green">
            {formatINR(summary.totalReceived)}
          </strong>
          <span className="crm-client-finance-kpi-sub">Recorded payments</span>
        </div>

        <div className="crm-client-finance-kpi">
          <span className="crm-client-finance-kpi-label">Outstanding</span>
          <strong className="crm-client-finance-kpi-value">
            {formatINR(summary.outstandingBalance)}
          </strong>
          <span className="crm-client-finance-kpi-sub">
            {summary.overdueAmount > 0 ? (
              <span className="crm-client-finance-overdue-note">
                Overdue: {formatINR(summary.overdueAmount)}
              </span>
            ) : (
              'No overdue balance'
            )}
          </span>
        </div>
      </section>

      {/* B. Monthly Recurring Retainer */}
      <section className="crm-client-finance-card" aria-label="Retainer configuration">
        <div className="crm-client-finance-card-head">
          <div className="crm-client-finance-card-title-wrap">
            <IndianRupee size={16} aria-hidden="true" />
            <h3>Monthly retainer</h3>
          </div>
          {!showRetainerForm && !openRetainer && (
            <button
              type="button"
              className="crm-client-finance-btn primary"
              onClick={openCreateRetainer}
              disabled={busy}
            >
              <Plus size={14} />
              <span>Set retainer</span>
            </button>
          )}
          {!showRetainerForm && openRetainer && (
            <div className="crm-client-finance-actions">
              <button
                type="button"
                className="crm-client-finance-btn"
                onClick={() => openEditRetainer(openRetainer)}
                disabled={busy}
              >
                Edit
              </button>
              {openRetainer.status === 'active' ? (
                <button
                  type="button"
                  className="crm-client-finance-btn"
                  onClick={() => handleRetainerStatusChange(openRetainer, 'paused')}
                  disabled={busy}
                >
                  <PauseCircle size={14} />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="crm-client-finance-btn"
                  onClick={() => handleRetainerStatusChange(openRetainer, 'active')}
                  disabled={busy}
                >
                  <PlayCircle size={14} />
                  <span>Resume</span>
                </button>
              )}
              <button
                type="button"
                className="crm-client-finance-btn danger"
                onClick={() => {
                  clearFeedback();
                  setConfirmingEndRetainer(true);
                }}
                disabled={busy}
              >
                <StopCircle size={14} />
                <span>End</span>
              </button>
            </div>
          )}
        </div>

        {showRetainerForm ? (
          <form className="crm-client-finance-form" onSubmit={handleSaveRetainer}>
            <div className="crm-client-finance-grid">
              <label className="crm-client-finance-field">
                <span>Monthly fee (₹ INR) *</span>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  value={retainerFee}
                  onChange={(e) => setRetainerFee(e.target.value)}
                  placeholder="e.g. 45000"
                  required
                />
              </label>
              <label className="crm-client-finance-field">
                <span>Billing start date *</span>
                <input
                  type="date"
                  value={retainerStartDate}
                  onChange={(e) => setRetainerStartDate(e.target.value)}
                  required
                />
              </label>
              <label className="crm-client-finance-field">
                <span>Monthly billing day (1–31) *</span>
                <input
                  type="number"
                  min="1"
                  max="31"
                  step="1"
                  value={retainerBillingDay}
                  onChange={(e) => setRetainerBillingDay(e.target.value)}
                  required
                />
              </label>
              <label className="crm-client-finance-field">
                <span>Service label (optional)</span>
                <input
                  type="text"
                  value={retainerServiceLabel}
                  onChange={(e) => setRetainerServiceLabel(e.target.value)}
                  placeholder="e.g. Performance Marketing Retainer"
                />
              </label>
            </div>
            <label className="crm-client-finance-field">
              <span>Retainer notes (optional)</span>
              <input
                type="text"
                value={retainerNotes}
                onChange={(e) => setRetainerNotes(e.target.value)}
                placeholder="Billing cycle notes…"
              />
            </label>
            <p className="crm-client-finance-hint">
              Days 29–31 automatically clamp to the last day of shorter months (e.g. Feb 28/29).
              Retainer changes apply to future invoices only.
            </p>
            <div className="crm-client-finance-form-footer">
              <button
                type="button"
                className="crm-client-finance-btn"
                onClick={() => setShowRetainerForm(false)}
                disabled={busy}
              >
                Cancel
              </button>
              <button type="submit" className="crm-client-finance-btn primary" disabled={busy}>
                {busy ? 'Saving…' : editingRetainerId ? 'Save retainer' : 'Create retainer'}
              </button>
            </div>
          </form>
        ) : openRetainer ? (
          <div className="crm-client-finance-retainer-details">
            <div className="crm-client-finance-retainer-top">
              <div>
                <strong>{formatINR(openRetainer.monthly_fee)} / month</strong>
                {openRetainer.service_label && (
                  <span className="crm-client-finance-muted"> · {openRetainer.service_label}</span>
                )}
              </div>
              <span className={`crm-client-finance-pill retainer-${openRetainer.status}`}>
                {RETAINER_STATUS_LABELS[openRetainer.status]}
              </span>
            </div>
            <div className="crm-client-finance-meta-row">
              <span>Start date: {formatShortDate(openRetainer.billing_start_date)}</span>
              <span>
                Billing day: {openRetainer.billing_day}
                {openRetainer.billing_day >= 29 ? ' (clamped to month-end)' : ''}
              </span>
            </div>
            {openRetainer.notes && (
              <p className="crm-client-finance-note-text">{openRetainer.notes}</p>
            )}
            {confirmingEndRetainer && (
              <div className="crm-client-finance-inline-form danger" role="alertdialog" aria-label="Confirm ending retainer">
                <div className="crm-client-finance-inline-head">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <strong>End monthly retainer?</strong>
                </div>
                <p className="crm-client-finance-hint">
                  Ended retainers are permanently archived in history and cannot be reactivated. Existing invoices will remain unchanged.
                </p>
                <div className="crm-client-finance-form-footer">
                  <button
                    type="button"
                    className="crm-client-finance-btn"
                    onClick={() => setConfirmingEndRetainer(false)}
                    disabled={busy}
                  >
                    Keep retainer
                  </button>
                  <button
                    type="button"
                    className="crm-client-finance-btn danger"
                    onClick={() => handleRetainerStatusChange(openRetainer, 'ended')}
                    disabled={busy}
                  >
                    {busy ? 'Ending…' : 'Confirm end retainer'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="crm-client-finance-empty">
            No active retainer configured. Set a monthly retainer or add one-time charges below.
          </p>
        )}

        {endedRetainers.length > 0 && (
          <div className="crm-client-finance-history-strip">
            <span className="crm-client-finance-history-label">
              Previous ended retainers ({endedRetainers.length}):
            </span>
            {endedRetainers.map((r) => (
              <span key={r.id} className="crm-client-finance-history-chip">
                {formatINR(r.monthly_fee)}/mo
                {r.service_label ? ` · ${r.service_label}` : ''} (ended {formatShortDate(r.ended_at)})
              </span>
            ))}
          </div>
        )}
      </section>

      {/* C. Additional Charges */}
      <section className="crm-client-finance-card" aria-label="Additional charges">
        <div className="crm-client-finance-card-head">
          <div className="crm-client-finance-card-title-wrap">
            <Receipt size={16} aria-hidden="true" />
            <h3>Additional charges</h3>
          </div>
          {!showChargeForm && (
            <button
              type="button"
              className="crm-client-finance-btn"
              onClick={() => {
                clearFeedback();
                setShowChargeForm(true);
              }}
              disabled={busy}
            >
              <Plus size={14} />
              <span>Add charge</span>
            </button>
          )}
        </div>

        {showChargeForm && (
          <form className="crm-client-finance-form" onSubmit={handleAddCharge}>
            <div className="crm-client-finance-grid three">
              <label className="crm-client-finance-field">
                <span>Description *</span>
                <input
                  type="text"
                  value={chargeDesc}
                  onChange={(e) => setChargeDesc(e.target.value)}
                  placeholder="e.g. Video shoot add-on"
                  required
                />
              </label>
              <label className="crm-client-finance-field">
                <span>Amount (₹ INR) *</span>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  value={chargeAmount}
                  onChange={(e) => setChargeAmount(e.target.value)}
                  placeholder="e.g. 12000"
                  required
                />
              </label>
              <label className="crm-client-finance-field">
                <span>Billing month *</span>
                <input
                  type="month"
                  value={chargeMonth}
                  onChange={(e) => setChargeMonth(e.target.value)}
                  required
                />
              </label>
            </div>
            <div className="crm-client-finance-form-footer">
              <button
                type="button"
                className="crm-client-finance-btn"
                onClick={() => setShowChargeForm(false)}
                disabled={busy}
              >
                Cancel
              </button>
              <button type="submit" className="crm-client-finance-btn primary" disabled={busy}>
                {busy ? 'Adding…' : 'Add charge'}
              </button>
            </div>
          </form>
        )}

        {charges.length === 0 ? (
          <p className="crm-client-finance-empty">No additional charges recorded for this client.</p>
        ) : (
          <div className="crm-client-finance-list">
            {charges.map((charge) => (
              <div key={charge.id} className="crm-client-finance-row">
                <div className="crm-client-finance-row-main">
                  <strong>{charge.description}</strong>
                  <span className="crm-client-finance-muted">
                    {formatBillingMonth(charge.billing_month)}
                    {charge.invoice_id && invoiceNumberById.get(charge.invoice_id)
                      ? ` · Invoiced on ${invoiceNumberById.get(charge.invoice_id)}`
                      : ''}
                  </span>
                </div>
                <div className="crm-client-finance-row-right">
                  <strong>{formatINR(charge.amount)}</strong>
                  <span className={`crm-client-finance-pill charge-${charge.status}`}>
                    {charge.status === 'unbilled'
                      ? 'Unbilled'
                      : charge.status === 'billed'
                        ? 'Billed'
                        : 'Cancelled'}
                  </span>
                  {charge.status === 'unbilled' && (
                    <button
                      type="button"
                      className="crm-client-finance-link danger"
                      onClick={() => handleCancelCharge(charge)}
                      disabled={busy}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* D. Monthly Invoices */}
      <section className="crm-client-finance-card" aria-label="Client invoices">
        <div className="crm-client-finance-card-head wrap">
          <div className="crm-client-finance-card-title-wrap">
            <FileText size={16} aria-hidden="true" />
            <h3>Invoices</h3>
          </div>
          <div className="crm-client-finance-gen-bar">
            <input
              type="month"
              aria-label="Select billing month to generate invoice"
              value={invoiceMonth}
              onChange={(e) => setInvoiceMonth(e.target.value)}
              disabled={busy}
            />
            <button
              type="button"
              className="crm-client-finance-btn primary"
              onClick={handleGenerateInvoice}
              disabled={busy}
            >
              <Plus size={14} />
              <span>Generate Monthly Invoice</span>
            </button>
          </div>
        </div>
        {clampedPreview && (
          <p className="crm-client-finance-hint">
            Due date for {formatBillingMonth(invoiceMonth)} will resolve to{' '}
            <strong>{formatShortDate(clampedPreview)}</strong>.
          </p>
        )}

        {invoices.length === 0 ? (
          <p className="crm-client-finance-empty">
            No invoices generated yet. Select a billing month and click Generate Monthly Invoice.
          </p>
        ) : (
          <div className="crm-client-finance-invoices">
            {invoices.map((inv) => {
              const effectiveStatus = getEffectiveInvoiceStatus(inv);
              const remaining = getInvoiceRemainingBalance(inv);
              const items = lineItemsByInvoice.get(inv.id) ?? [];
              const isExpanded = expandedInvoiceId === inv.id;
              const isPaying = payingInvoiceId === inv.id;
              const isCancelling = cancellingInvoiceId === inv.id;
              const canPay =
                effectiveStatus === 'issued' ||
                effectiveStatus === 'partially_paid' ||
                effectiveStatus === 'overdue';
              const canCancel = canCancelClientInvoice(inv, payments);

              return (
                <article key={inv.id} className="crm-client-finance-invoice">
                  <div className="crm-client-finance-invoice-top">
                    <div className="crm-client-finance-invoice-id">
                      <button
                        type="button"
                        className="crm-client-finance-expand-btn"
                        onClick={() => setExpandedInvoiceId(isExpanded ? null : inv.id)}
                        aria-expanded={isExpanded}
                      >
                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        <strong>{inv.invoice_number}</strong>
                      </button>
                      <span className={`crm-client-finance-pill inv-${effectiveStatus}`}>
                        {INVOICE_STATUS_LABELS[effectiveStatus]}
                      </span>
                      <span className="crm-client-finance-muted">
                        {formatBillingMonth(inv.billing_month)}
                      </span>
                    </div>

                    <div className="crm-client-finance-invoice-amounts">
                      <span>Total: <strong>{formatINR(inv.total_amount)}</strong></span>
                      <span>Paid: <strong>{formatINR(inv.amount_paid)}</strong></span>
                      <span>
                        Balance:{' '}
                        <strong className={effectiveStatus === 'overdue' ? 'tone-red' : ''}>
                          {formatINR(remaining)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="crm-client-finance-invoice-meta">
                    <span>
                      {inv.status === 'draft' ? 'Invoice date:' : 'Issued:'}{' '}
                      {formatShortDate(inv.invoice_date)}
                    </span>
                    <span>Due: {formatShortDate(inv.due_date)}</span>
                    <div className="crm-client-finance-invoice-actions">
                      {inv.status === 'draft' && (
                        <button
                          type="button"
                          className="crm-client-finance-btn primary small"
                          onClick={() => handleIssueInvoice(inv)}
                          disabled={busy}
                        >
                          Issue Invoice
                        </button>
                      )}
                      {canPay && (
                        <button
                          type="button"
                          className="crm-client-finance-btn primary small"
                          onClick={() => openRecordPayment(inv)}
                          disabled={busy}
                        >
                          Record Payment
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          className="crm-client-finance-btn danger small"
                          onClick={() => {
                            clearFeedback();
                            setCancellingInvoiceId(inv.id);
                            setCancelReason('');
                            setCancelLinkedCharges(false);
                          }}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  {inv.status === 'cancelled' && inv.cancel_reason && (
                    <p className="crm-client-finance-cancel-note">
                      Cancelled: {inv.cancel_reason}
                    </p>
                  )}

                  {isExpanded && (
                    <div className="crm-client-finance-line-items">
                      <p className="crm-client-finance-subhead">Snapshotted line items</p>
                      {items.length === 0 ? (
                        <p className="crm-client-finance-empty">No line items.</p>
                      ) : (
                        <ul>
                          {items.map((item) => (
                            <li key={item.id}>
                              <span>
                                {item.description}
                                <small className="crm-client-finance-muted">
                                  {' '}
                                  ({item.item_type === 'retainer' ? 'Retainer' : 'Additional charge'})
                                </small>
                              </span>
                              <strong>{formatINR(item.amount)}</strong>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {isCancelling && (
                    <form
                      className="crm-client-finance-inline-form danger"
                      onSubmit={handleConfirmCancelInvoice}
                    >
                      <div className="crm-client-finance-inline-head">
                        <AlertTriangle size={15} aria-hidden="true" />
                        <strong>Cancel invoice {inv.invoice_number}</strong>
                      </div>
                      <label className="crm-client-finance-field">
                        <span>Cancellation reason</span>
                        <input
                          type="text"
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="e.g. Generated for wrong month"
                        />
                      </label>
                      <label className="crm-client-finance-checkbox">
                        <input
                          type="checkbox"
                          checked={cancelLinkedCharges}
                          onChange={(e) => setCancelLinkedCharges(e.target.checked)}
                        />
                        <span>
                          Also cancel linked additional charges (leave unchecked to release them back to unbilled)
                        </span>
                      </label>
                      <div className="crm-client-finance-form-footer">
                        <button
                          type="button"
                          className="crm-client-finance-btn"
                          onClick={() => setCancellingInvoiceId(null)}
                          disabled={busy}
                        >
                          Keep invoice
                        </button>
                        <button
                          type="submit"
                          className="crm-client-finance-btn danger"
                          disabled={busy}
                        >
                          {busy ? 'Cancelling…' : 'Confirm cancel'}
                        </button>
                      </div>
                    </form>
                  )}

                  {isPaying && (
                    <form
                      className="crm-client-finance-inline-form"
                      onSubmit={(e) => handleRecordPayment(e, inv)}
                    >
                      <div className="crm-client-finance-inline-head">
                        <Wallet size={15} aria-hidden="true" />
                        <strong>
                          Record payment for {inv.invoice_number} (Remaining: {formatINR(remaining)})
                        </strong>
                      </div>
                      <div className="crm-client-finance-grid">
                        <label className="crm-client-finance-field">
                          <span>Amount (₹ INR) *</span>
                          <input
                            type="number"
                            min="0.01"
                            max={remaining}
                            step="0.01"
                            value={paymentAmount}
                            onChange={(e) => setPaymentAmount(e.target.value)}
                            required
                          />
                        </label>
                        <label className="crm-client-finance-field">
                          <span>Payment date *</span>
                          <input
                            type="date"
                            value={paymentDate}
                            onChange={(e) => setPaymentDate(e.target.value)}
                            required
                          />
                        </label>
                        <label className="crm-client-finance-field">
                          <span>Payment method *</span>
                          <select
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                          >
                            {PAYMENT_METHOD_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="crm-client-finance-field">
                          <span>Transaction reference</span>
                          <input
                            type="text"
                            value={paymentRef}
                            onChange={(e) => setPaymentRef(e.target.value)}
                            placeholder="UTR / Reference ID"
                          />
                        </label>
                      </div>
                      <label className="crm-client-finance-field">
                        <span>Internal note</span>
                        <input
                          type="text"
                          value={paymentNotes}
                          onChange={(e) => setPaymentNotes(e.target.value)}
                          placeholder="Optional payment note…"
                        />
                      </label>
                      <div className="crm-client-finance-form-footer">
                        <button
                          type="button"
                          className="crm-client-finance-btn"
                          onClick={() => setPayingInvoiceId(null)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="crm-client-finance-btn primary"
                          disabled={busy}
                        >
                          {busy ? 'Recording…' : 'Save payment'}
                        </button>
                      </div>
                    </form>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* E. Payment History (Append-Only Ledger) */}
      <section className="crm-client-finance-card" aria-label="Payment history">
        <div className="crm-client-finance-card-head">
          <div className="crm-client-finance-card-title-wrap">
            <Wallet size={16} aria-hidden="true" />
            <h3>Payment history</h3>
          </div>
          <span className="crm-client-finance-muted">{payments.length} entries</span>
        </div>

        {payments.length === 0 ? (
          <p className="crm-client-finance-empty">No payments recorded for this client yet.</p>
        ) : (
          <div className="crm-client-finance-list">
            {payments.map((pay) => {
              const isReversal = pay.entry_type === 'reversal';
              const isAlreadyReversed = reversedPaymentIds.has(pay.id);
              const isReversing = reversingPaymentId === pay.id;

              return (
                <div key={pay.id} className="crm-client-finance-payment-wrap">
                  <div className="crm-client-finance-row">
                    <div className="crm-client-finance-row-main">
                      <div>
                        <strong>
                          {invoiceNumberById.get(pay.invoice_id) || 'Invoice'} ·{' '}
                          {PAYMENT_METHOD_LABELS[pay.payment_method]}
                        </strong>
                        {isReversal && (
                          <span className="crm-client-finance-pill inv-cancelled">Reversal</span>
                        )}
                        {isAlreadyReversed && (
                          <span className="crm-client-finance-pill charge-cancelled">Reversed</span>
                        )}
                      </div>
                      <span className="crm-client-finance-muted">
                        {formatShortDate(pay.payment_date)} · By {profileName(pay.recorded_by)}
                        {pay.transaction_ref ? ` · Ref: ${pay.transaction_ref}` : ''}
                      </span>
                      {pay.notes && <span className="crm-client-finance-note-text">{pay.notes}</span>}
                    </div>
                    <div className="crm-client-finance-row-right">
                      <strong className={isReversal ? 'tone-red' : 'tone-green'}>
                        {isReversal ? `-${formatINR(Math.abs(pay.amount))}` : `+${formatINR(pay.amount)}`}
                      </strong>
                      {!isReversal && !isAlreadyReversed && (
                        <button
                          type="button"
                          className="crm-client-finance-link danger"
                          onClick={() => {
                            clearFeedback();
                            setReversingPaymentId(pay.id);
                            setReversalReason('');
                          }}
                          disabled={busy}
                        >
                          Reverse
                        </button>
                      )}
                    </div>
                  </div>

                  {isReversing && (
                    <form
                      className="crm-client-finance-inline-form danger"
                      onSubmit={handleConfirmReversePayment}
                    >
                      <label className="crm-client-finance-field">
                        <span>Reversal reason * (creates an auditable reversal entry)</span>
                        <input
                          type="text"
                          value={reversalReason}
                          onChange={(e) => setReversalReason(e.target.value)}
                          placeholder="e.g. Entered duplicate UPI transfer"
                          required
                        />
                      </label>
                      <div className="crm-client-finance-form-footer">
                        <button
                          type="button"
                          className="crm-client-finance-btn"
                          onClick={() => setReversingPaymentId(null)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="crm-client-finance-btn danger"
                          disabled={busy}
                        >
                          {busy ? 'Reversing…' : 'Confirm reversal'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
