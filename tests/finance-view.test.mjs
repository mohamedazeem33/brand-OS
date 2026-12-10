import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const financeViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'finance', 'FinanceView.tsx'),
  'utf8',
);
const financeCssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'finance.css'),
  'utf8',
);

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

test('1. Finance page is wired as admin-only in App.tsx with topbar-finance and replaces legacy PlaceholderPage', () => {
  assert.match(appSource, /import \{ FinanceView \} from '@\/components\/finance\/FinanceView'/);
  assert.match(appSource, /\{ id: 'finance', label: 'Finance', icon: Tag, adminOnly: true \}/);
  assert.match(appSource, /page === 'finance' \? 'topbar topbar-finance'/);
  assert.match(appSource, /\{isAdmin && page === 'finance' && <FinanceView \/>\}/);
  assert.doesNotMatch(appSource, /^function PlaceholderPage\(/m);
});

test('2. FinanceView renders only the clean Finance header and intentionally empty workspace with zero dummy content', () => {
  assert.match(financeViewSource, /<h1 className="crm-finance-title">Finance<\/h1>/);
  assert.match(financeViewSource, /className="crm-finance-workspace"/);
  assert.doesNotMatch(financeViewSource, /<table|revenue|expense|transaction|chart|Coming next|Phase 1/i);
});

test('3. src/styles/finance.css scopes all CSS selectors under .topbar.topbar-finance or .crm-finance', () => {
  const lines = financeCssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.topbar.topbar-finance') &&
      !trimmed.startsWith('.crm-finance')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

console.log(`\nAll ${passed} Finance view tests passed.`);
