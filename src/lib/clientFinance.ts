// Pure types, billing-date math, INR formatting, overdue calculation, and validation
// for Client Finance (Phase 1).

export type RetainerStatus = 'active' | 'paused' | 'ended';
export type AdditionalChargeStatus = 'unbilled' | 'billed' | 'cancelled';
export type ClientInvoiceStatus =
  | 'draft'
  | 'issued'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'cancelled';
export type PaymentMethod = 'upi' | 'bank_transfer' | 'card' | 'cash' | 'cheque' | 'other';
export type PaymentEntryType = 'payment' | 'reversal';

export type ClientRetainer = {
  id: string;
  client_id: string;
  service_label: string | null;
  monthly_fee: number;
  currency: 'INR';
  billing_start_date: string;
  billing_day: number;
  status: RetainerStatus;
  paused_at: string | null;
  ended_at: string | null;
  notes: string;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientAdditionalCharge = {
  id: string;
  client_id: string;
  billing_month: string;
  description: string;
  amount: number;
  currency: 'INR';
  status: AdditionalChargeStatus;
  invoice_id: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientInvoice = {
  id: string;
  client_id: string;
  retainer_id: string | null;
  invoice_number: string;
  billing_month: string;
  invoice_date: string;
  due_date: string;
  currency: 'INR';
  subtotal: number;
  total_amount: number;
  amount_paid: number;
  status: ClientInvoiceStatus;
  issued_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  notes: string;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ClientInvoiceLineItem = {
  id: string;
  invoice_id: string;
  client_id: string;
  item_type: 'retainer' | 'additional_charge';
  additional_charge_id: string | null;
  description: string;
  amount: number;
  sort_order: number;
  created_at: string;
};

export type ClientPayment = {
  id: string;
  client_id: string;
  invoice_id: string;
  payment_date: string;
  amount: number;
  entry_type: PaymentEntryType;
  reverses_payment_id: string | null;
  currency: 'INR';
  payment_method: PaymentMethod;
  transaction_ref: string | null;
  notes: string;
  recorded_by: string;
  created_at: string;
};

export const PAYMENT_METHOD_OPTIONS: readonly { value: PaymentMethod; label: string }[] = [
  { value: 'upi', label: 'UPI' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'other', label: 'Other' },
];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  bank_transfer: 'Bank Transfer',
  card: 'Card',
  cash: 'Cash',
  cheque: 'Cheque',
  other: 'Other',
};

export const INVOICE_STATUS_LABELS: Record<ClientInvoiceStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};

export const RETAINER_STATUS_LABELS: Record<RetainerStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  ended: 'Ended',
};

export function roundCurrency(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function formatINR(amount: number): string {
  const num = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const hasDecimals = Math.abs(num - Math.trunc(num)) > 0.0001;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(num);
}

/**
 * Normalizes 'YYYY-MM' or 'YYYY-MM-DD' into 'YYYY-MM-01'.
 * Returns null if the input is not a valid calendar year-month.
 */
export function normalizeBillingMonthInput(input: string): string | null {
  const trimmed = (input || '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

export function getCurrentBillingMonthValue(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function formatBillingMonth(billingMonthIso: string): string {
  const normalized = normalizeBillingMonthInput(billingMonthIso);
  if (!normalized) return billingMonthIso;
  const [yearStr, monthStr] = normalized.split('-');
  const d = new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1, 1));
  return new Intl.DateTimeFormat('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

export function formatShortDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d);
  }
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

/**
 * Clamps a billing day (1..31) to the last day of the target billing month.
 * Mirrors PostgreSQL `public.clamp_billing_date(date, integer)` including leap years.
 */
export function clampBillingDate(billingMonthInput: string, billingDay: number): string {
  const normalized = normalizeBillingMonthInput(billingMonthInput);
  if (!normalized) {
    throw new Error('Invalid billing month.');
  }
  if (!Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31) {
    throw new Error('Billing day must be an integer between 1 and 31.');
  }
  const [yearStr, monthStr] = normalized.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  // Day 0 of next month gives exact last day of target month (28/29/30/31)
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedDay = Math.min(billingDay, lastDayOfMonth);
  return `${yearStr}-${monthStr}-${String(clampedDay).padStart(2, '0')}`;
}

export function getInvoiceRemainingBalance(
  invoice: Pick<ClientInvoice, 'total_amount' | 'amount_paid' | 'status'>,
): number {
  if (invoice.status === 'cancelled') return 0;
  return Math.max(0, roundCurrency(Number(invoice.total_amount) - Number(invoice.amount_paid)));
}

/**
 * Mirrors `cancel_client_invoice` RPC rule: an invoice cannot be cancelled if it is
 * already cancelled, has a non-zero paid balance, or has any recorded payment/reversal
 * entries in the append-only payment ledger.
 */
export function canCancelClientInvoice(
  invoice: Pick<ClientInvoice, 'id' | 'status' | 'amount_paid'>,
  payments: Pick<ClientPayment, 'invoice_id'>[],
): boolean {
  if (invoice.status === 'cancelled') return false;
  if (Number(invoice.amount_paid) > 0) return false;
  return !payments.some((p) => p.invoice_id === invoice.id);
}

/**
 * Computes effective invoice status dynamically so overdue state is always
 * accurate without relying on a background cron job.
 */
export function getEffectiveInvoiceStatus(
  invoice: Pick<ClientInvoice, 'status' | 'due_date' | 'total_amount' | 'amount_paid'>,
  todayIso?: string,
): ClientInvoiceStatus {
  if (invoice.status === 'draft' || invoice.status === 'cancelled' || invoice.status === 'paid') {
    return invoice.status;
  }
  const remaining = getInvoiceRemainingBalance(invoice);
  if (remaining <= 0) {
    return 'paid';
  }
  const today = todayIso || new Date().toLocaleDateString('en-CA');
  if (invoice.due_date && invoice.due_date < today) {
    return 'overdue';
  }
  return invoice.status === 'partially_paid' ? 'partially_paid' : 'issued';
}

export type ClientFinanceSummary = {
  openRetainer: ClientRetainer | null;
  activeRetainerFee: number | null;
  retainerStatus: RetainerStatus | null;
  totalBilled: number;
  totalReceived: number;
  outstandingBalance: number;
  overdueAmount: number;
  overdueCount: number;
};

export function computeClientFinanceSummary(
  retainers: ClientRetainer[],
  invoices: ClientInvoice[],
  todayIso?: string,
): ClientFinanceSummary {
  const openRetainer =
    retainers.find((r) => r.status === 'active' || r.status === 'paused') ?? null;

  let totalBilled = 0;
  let totalReceived = 0;
  let outstandingBalance = 0;
  let overdueAmount = 0;
  let overdueCount = 0;

  for (const inv of invoices) {
    if (inv.status === 'draft' || inv.status === 'cancelled') continue;
    const total = roundCurrency(Number(inv.total_amount));
    const paid = roundCurrency(Number(inv.amount_paid));
    const remaining = getInvoiceRemainingBalance(inv);
    const effective = getEffectiveInvoiceStatus(inv, todayIso);

    totalBilled = roundCurrency(totalBilled + total);
    totalReceived = roundCurrency(totalReceived + paid);
    outstandingBalance = roundCurrency(outstandingBalance + remaining);

    if (effective === 'overdue' && remaining > 0) {
      overdueAmount = roundCurrency(overdueAmount + remaining);
      overdueCount += 1;
    }
  }

  return {
    openRetainer,
    activeRetainerFee: openRetainer ? roundCurrency(Number(openRetainer.monthly_fee)) : null,
    retainerStatus: openRetainer ? openRetainer.status : null,
    totalBilled,
    totalReceived,
    outstandingBalance,
    overdueAmount,
    overdueCount,
  };
}

export function validateRetainerInput(input: {
  monthlyFee: string;
  billingStartDate: string;
  billingDay: string;
}): string | null {
  const fee = Number(input.monthlyFee);
  if (!Number.isFinite(fee) || fee <= 0) {
    return 'Monthly retainer fee must be greater than ₹0.';
  }
  if (!input.billingStartDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.billingStartDate)) {
    return 'Please select a valid billing start date.';
  }
  const day = Number(input.billingDay);
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    return 'Billing day must be a whole number between 1 and 31.';
  }
  return null;
}

export function validateAdditionalChargeInput(input: {
  description: string;
  amount: string;
  billingMonth: string;
}): string | null {
  if (!input.description || !input.description.trim()) {
    return 'Charge description is required.';
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'Charge amount must be greater than ₹0.';
  }
  if (!normalizeBillingMonthInput(input.billingMonth)) {
    return 'Please select a valid billing month.';
  }
  return null;
}

export function validatePaymentInput(input: {
  amount: string;
  paymentDate: string;
  remainingBalance: number;
}): string | null {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'Payment amount must be greater than ₹0.';
  }
  if (roundCurrency(amount) > roundCurrency(input.remainingBalance)) {
    return `Payment amount cannot exceed the remaining balance (${formatINR(input.remainingBalance)}).`;
  }
  if (!input.paymentDate || !/^\d{4}-\d{2}-\d{2}$/.test(input.paymentDate)) {
    return 'Please select a valid payment date.';
  }
  return null;
}
