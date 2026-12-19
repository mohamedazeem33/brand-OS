// ============================================================================
// Client Finance (Phase 1) Unit & Schema Invariant Test Suite
//
// Directly transpiles and executes src/lib/clientFinance.ts via esbuild and
// verifies SQL migration, RLS, atomic RPCs, ClientModals tabs, ClientFinanceTab,
// and CSS scoping invariants.
// ============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const financeTs = fs.readFileSync(path.join(repoRoot, 'src/lib/clientFinance.ts'), 'utf8');
const { code: compiledJs } = await transform(financeTs, {
  loader: 'ts',
  format: 'esm',
  target: 'esnext',
});
const finance = await import(
  `data:text/javascript;base64,${Buffer.from(compiledJs, 'utf8').toString('base64')}`
);

const {
  formatINR,
  normalizeBillingMonthInput,
  clampBillingDate,
  getInvoiceRemainingBalance,
  canCancelClientInvoice,
  getEffectiveInvoiceStatus,
  computeClientFinanceSummary,
  validateRetainerInput,
  validateAdditionalChargeInput,
  validatePaymentInput,
} = finance;

const migrationSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261217194500_create_client_finance.sql'),
  'utf8',
);
const clientModalsSrc = fs.readFileSync(
  path.join(repoRoot, 'src/components/clients/ClientModals.tsx'),
  'utf8',
);
const financeTabSrc = fs.readFileSync(
  path.join(repoRoot, 'src/components/clients/ClientFinanceTab.tsx'),
  'utf8',
);
const financeCssSrc = fs.readFileSync(
  path.join(repoRoot, 'src/styles/client-finance.css'),
  'utf8',
);

console.log('Running Client Finance (Phase 1) Tests...\n');

// 1. INR formatting & billing month normalization
{
  assert.match(formatINR(45000), /₹45,000/);
  assert.match(formatINR(125000.5), /₹1,25,000\.50/);
  assert.equal(normalizeBillingMonthInput('2026-12'), '2026-12-01');
  assert.equal(normalizeBillingMonthInput('2026-02-18'), '2026-02-01');
  assert.equal(normalizeBillingMonthInput('2026-13'), null);
  assert.equal(normalizeBillingMonthInput('invalid'), null);
}
console.log('PASS 1: INR formatting and billing month normalization verified');

// 2. Billing day 29, 30, 31 month-end clamping (including February & leap years)
{
  // Non-leap year February (2026) -> 28
  assert.equal(clampBillingDate('2026-02', 29), '2026-02-28');
  assert.equal(clampBillingDate('2026-02', 30), '2026-02-28');
  assert.equal(clampBillingDate('2026-02', 31), '2026-02-28');
  assert.equal(clampBillingDate('2026-02', 15), '2026-02-15');

  // Leap year February (2028) -> 29
  assert.equal(clampBillingDate('2028-02', 29), '2028-02-29');
  assert.equal(clampBillingDate('2028-02', 30), '2028-02-29');
  assert.equal(clampBillingDate('2028-02', 31), '2028-02-29');

  // 30-day month (April 2026) -> 30
  assert.equal(clampBillingDate('2026-04', 31), '2026-04-30');
  assert.equal(clampBillingDate('2026-04', 30), '2026-04-30');

  // 31-day month (January 2026) -> 31
  assert.equal(clampBillingDate('2026-01', 31), '2026-01-31');

  // Invalid days rejected
  assert.throws(() => clampBillingDate('2026-02', 0));
  assert.throws(() => clampBillingDate('2026-02', 32));
}
console.log('PASS 2: Billing day 29, 30, 31 month-end clamping (Feb & leap years) verified');

// 3. Dynamic overdue calculation, remaining balance, and finance summary
{
  const retainers = [
    { id: 'r1', status: 'active', monthly_fee: 40000 },
    { id: 'r0', status: 'ended', monthly_fee: 30000 },
  ];
  const invoices = [
    // Draft invoice -> excluded from billed/outstanding/overdue
    { id: 'i1', status: 'draft', due_date: '2026-10-01', total_amount: 40000, amount_paid: 0 },
    // Issued & past due -> dynamically overdue
    { id: 'i2', status: 'issued', due_date: '2026-11-10', total_amount: 40000, amount_paid: 0 },
    // Partially paid & past due -> dynamically overdue for remaining balance only
    { id: 'i3', status: 'partially_paid', due_date: '2026-12-01', total_amount: 50000, amount_paid: 20000 },
    // Issued & future due -> stays issued, NOT overdue
    { id: 'i4', status: 'issued', due_date: '2026-12-25', total_amount: 40000, amount_paid: 0 },
    // Fully paid -> stays paid
    { id: 'i5', status: 'paid', due_date: '2026-10-10', total_amount: 40000, amount_paid: 40000 },
    // Cancelled -> excluded from totals, remaining = 0
    { id: 'i6', status: 'cancelled', due_date: '2026-09-10', total_amount: 40000, amount_paid: 0 },
  ];

  const today = '2026-12-17';
  assert.equal(getEffectiveInvoiceStatus(invoices[0], today), 'draft');
  assert.equal(getEffectiveInvoiceStatus(invoices[1], today), 'overdue');
  assert.equal(getEffectiveInvoiceStatus(invoices[2], today), 'overdue');
  assert.equal(getEffectiveInvoiceStatus(invoices[3], today), 'issued');
  assert.equal(getEffectiveInvoiceStatus(invoices[4], today), 'paid');
  assert.equal(getEffectiveInvoiceStatus(invoices[5], today), 'cancelled');
  assert.equal(getInvoiceRemainingBalance(invoices[2]), 30000);
  assert.equal(getInvoiceRemainingBalance(invoices[5]), 0);

  const summary = computeClientFinanceSummary(retainers, invoices, today);
  assert.equal(summary.activeRetainerFee, 40000);
  assert.equal(summary.retainerStatus, 'active');
  assert.equal(summary.totalBilled, 170000); // i2 + i3 + i4 + i5
  assert.equal(summary.totalReceived, 60000); // 20000 + 40000
  assert.equal(summary.outstandingBalance, 110000); // 40000 + 30000 + 40000
  assert.equal(summary.overdueAmount, 70000); // i2 (40000) + i3 remaining (30000)
  assert.equal(summary.overdueCount, 2);
}
console.log('PASS 3: Dynamic overdue status, remaining balance, and summary calculations verified');

// 4. Form validation helpers reject invalid fees, billing days, charges, and overpayments
{
  assert.equal(
    validateRetainerInput({ monthlyFee: '45000', billingStartDate: '2026-12-01', billingDay: '31' }),
    null,
  );
  assert.ok(validateRetainerInput({ monthlyFee: '0', billingStartDate: '2026-12-01', billingDay: '10' }));
  assert.ok(validateRetainerInput({ monthlyFee: '45000', billingStartDate: '2026-12-01', billingDay: '32' }));
  assert.ok(validateRetainerInput({ monthlyFee: '45000', billingStartDate: 'bad', billingDay: '10' }));

  assert.equal(
    validateAdditionalChargeInput({ description: 'Ad shoot', amount: '12000', billingMonth: '2026-12' }),
    null,
  );
  assert.ok(validateAdditionalChargeInput({ description: '   ', amount: '12000', billingMonth: '2026-12' }));
  assert.ok(validateAdditionalChargeInput({ description: 'Ad shoot', amount: '-10', billingMonth: '2026-12' }));

  assert.equal(
    validatePaymentInput({ amount: '15000', paymentDate: '2026-12-17', remainingBalance: 30000 }),
    null,
  );
  assert.ok(
    validatePaymentInput({ amount: '30001', paymentDate: '2026-12-17', remainingBalance: 30000 }),
    'Overpayment must be rejected',
  );
  assert.ok(validatePaymentInput({ amount: '0', paymentDate: '2026-12-17', remainingBalance: 30000 }));
}
console.log('PASS 4: Retainer, additional charge, and payment/overpayment validations verified');

// 5. SQL migration enforces 5 tables, client-access RLS (without altering clients RLS), immutability & atomic RPCs
{
  // Five tables created
  for (const tbl of [
    'public.client_retainers',
    'public.client_invoices',
    'public.client_additional_charges',
    'public.client_invoice_line_items',
    'public.client_payments',
  ]) {
    assert.match(migrationSql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl.replace('.', '\\.')}`));
    assert.match(migrationSql, new RegExp(`ALTER TABLE ${tbl.replace('.', '\\.')} ENABLE ROW LEVEL SECURITY;`));
  }

  // Preserves existing clients SELECT policy untouched (no ALTER/DROP POLICY ON clients)
  assert.doesNotMatch(
    migrationSql,
    /POLICY[\s\S]*?ON\s+(?:public\.)?clients\b/i,
    'Migration must NOT alter existing public.clients RLS policies',
  );

  // Access helper mirrors existing clients access (admin OR active assigned employee)
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.can_access_client\(p_client_id uuid\)/);
  assert.match(migrationSql, /public\.is_admin\(\)\s*OR \(public\.is_active_employee\(\) AND c\.assigned_to = auth\.uid\(\)\)/);

  // Key constraints & indexes
  assert.match(migrationSql, /billing_day smallint NOT NULL CHECK \(billing_day BETWEEN 1 AND 31\)/);
  assert.match(migrationSql, /client_retainers_one_open_per_client_idx[\s\S]*?WHERE status IN \('active', 'paused'\)/);
  assert.match(migrationSql, /client_invoices_unique_active_month_idx[\s\S]*?WHERE status <> 'cancelled'/);

  // Atomic RPCs & safeguards
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.generate_client_monthly_invoice\(/);
  assert.match(migrationSql, /pg_advisory_xact_lock\(hashtext\('client_invoice:'/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.issue_client_invoice\(/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.cancel_client_invoice\(/);
  assert.match(migrationSql, /Cannot cancel an invoice that has recorded payments\./);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.record_client_payment\(/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.reverse_client_payment\(/);
  assert.match(migrationSql, /Recorded payments are append-only and cannot be modified or deleted/);
  // Regression guard: all 4 trigger functions must COALESCE current_setting('app.finance_rpc', true) to avoid SQL NULL three-valued logic bypass
  const coalesceMatches = migrationSql.match(/COALESCE\(current_setting\('app\.finance_rpc', true\), ''\) = '1'/g) ?? [];
  assert.equal(coalesceMatches.length, 4, 'All 4 finance guard triggers must COALESCE app.finance_rpc');

  // Regression guard: generate_client_monthly_invoice must lock unbilled additional charges FOR UPDATE
  // before summing/inserting the invoice and bill only the exact locked charge IDs
  const genFnStart = migrationSql.indexOf('CREATE OR REPLACE FUNCTION public.generate_client_monthly_invoice(');
  const genFnEnd = migrationSql.indexOf('REVOKE ALL ON FUNCTION public.generate_client_monthly_invoice(');
  const genFnSql = migrationSql.slice(genFnStart, genFnEnd);
  const lockPos = genFnSql.indexOf('FOR UPDATE');
  const insertInvPos = genFnSql.indexOf('INSERT INTO public.client_invoices');
  assert.ok(lockPos > 0 && insertInvPos > 0 && lockPos < insertInvPos, 'Unbilled charges must be locked FOR UPDATE before inserting client_invoices');
  assert.match(genFnSql, /v_locked_charge_ids uuid\[\]/);
  assert.match(genFnSql, /WHERE id = ANY\(v_locked_charge_ids\)/);
}
console.log('PASS 5: SQL migration enforces 5 tables, client-scoped RLS, immutability, lock-before-sum, and atomic RPCs');

// 6. ClientDetailModal tabs, lazy Finance mount, cancellation-after-reversal, UX safeguards, and CSS scoping
{
  // Overview default tab + reset on client switch + lazy mount only when activeTab === 'finance'
  assert.match(clientModalsSrc, /useState<'overview' \| 'finance'>\('overview'\)/);
  assert.match(clientModalsSrc, /setActiveTab\('overview'\);[\s\S]*?\[client\.id\]/);
  assert.match(clientModalsSrc, /\{activeTab === 'finance' \? \(\s*<ClientFinanceTab/);
  assert.match(financeTabSrc, /Generate Monthly Invoice/);
  assert.match(financeTabSrc, /supabase\.rpc\('generate_client_monthly_invoice'/);
  assert.match(financeTabSrc, /supabase\.rpc\('record_client_payment'/);
  assert.match(financeTabSrc, /supabase\.rpc\('reverse_client_payment'/);
  assert.match(financeTabSrc, /supabase\.rpc\('cancel_client_invoice'/);
  assert.match(financeTabSrc, /supabase\.rpc\('issue_client_invoice'/);

  // Cancellation visibility after payment reversal (regression test for UI/RPC parity)
  assert.equal(
    canCancelClientInvoice({ id: 'inv-1', status: 'draft', amount_paid: 0 }, []),
    true,
    'Unpaid draft invoice with zero payment entries should be cancellable',
  );
  assert.equal(
    canCancelClientInvoice({ id: 'inv-1', status: 'issued', amount_paid: 0 }, [{ invoice_id: 'inv-other' }]),
    true,
    'Payments on other invoices must not block cancelling an unpaid invoice',
  );
  assert.equal(
    canCancelClientInvoice({ id: 'inv-1', status: 'partially_paid', amount_paid: 10000 }, [{ invoice_id: 'inv-1' }]),
    false,
    'Invoice with recorded payment must not be cancellable',
  );
  assert.equal(
    canCancelClientInvoice(
      { id: 'inv-1', status: 'issued', amount_paid: 0 },
      [{ invoice_id: 'inv-1' }, { invoice_id: 'inv-1' }],
    ),
    false,
    'Invoice whose payment was fully reversed (net amount_paid=0, payment+reversal rows exist) must not show Cancel',
  );
  assert.equal(
    canCancelClientInvoice({ id: 'inv-1', status: 'cancelled', amount_paid: 0 }, []),
    false,
    'Already cancelled invoice must not be cancellable',
  );
  assert.match(financeTabSrc, /canCancelClientInvoice\(inv,\s*payments\)/);

  // UX safeguards: draft date label and retainer-end confirmation
  assert.match(financeTabSrc, /inv\.status === 'draft' \? 'Invoice date:' : 'Issued:'/);
  assert.match(financeTabSrc, /confirmingEndRetainer/);
  assert.match(financeTabSrc, /Confirm end retainer/);

  // Strict CSS scoping under .crm-client-modal or .crm-client-finance
  const lines = financeCssSrc.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.crm-client-modal') &&
      !trimmed.startsWith('.crm-client-finance')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
}
console.log('PASS 6: ClientDetailModal tabs, lazy Finance loading, and CSS scoping verified');

console.log('\nALL CLIENT FINANCE (PHASE 1) TESTS PASSED (6/6).\n');
