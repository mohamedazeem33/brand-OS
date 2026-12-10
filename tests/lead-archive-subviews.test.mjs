import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const leadsViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'LeadsView.tsx'),
  'utf8',
);
const unqualifiedSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'UnqualifiedLeadsView.tsx'),
  'utf8',
);
const deletedSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'DeletedLeadsView.tsx'),
  'utf8',
);
const archiveCssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'lead-archives.css'),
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

test('1. Sidebar removes Unqualified and Deleted leads entries and badges', () => {
  const navItemsBlock = appSource.match(/const navItems:[\s\S]*?\];/);
  assert.ok(navItemsBlock, 'navItems block must exist');
  assert.doesNotMatch(navItemsBlock[0], /id:\s*'unqualified_leads'/);
  assert.doesNotMatch(navItemsBlock[0], /id:\s*'deleted_leads'/);
  assert.doesNotMatch(appSource, /id === 'unqualified_leads' && unqualifiedLeads\.length/);
  assert.doesNotMatch(appSource, /id === 'deleted_leads' && deletedLeads\.length/);
});

test('2. Leads sidebar item stays active, topbar-leads applies, and breadcrumbs show Leads subviews', () => {
  assert.match(
    appSource,
    /isLeadsSectionActive =\s*id === 'leads' && \(page === 'leads' \|\| page === 'unqualified_leads' \|\| page === 'deleted_leads'\)/,
  );
  assert.match(appSource, /className=\{page === id \|\| isLeadsSectionActive \? 'active' : ''\}/);
  assert.match(
    appSource,
    /page === 'leads' \|\| page === 'unqualified_leads' \|\| page === 'deleted_leads' \? 'topbar topbar-leads'/,
  );
  assert.match(appSource, /<span>Leads<\/span>\s*<i>\/<\/i>\s*<strong>Unqualified leads<\/strong>/);
  assert.match(appSource, /<span>Leads<\/span>\s*<i>\/<\/i>\s*<strong>Deleted leads<\/strong>/);
});

test('3. Leads header archive buttons remain visible to admins even when counts are zero', () => {
  assert.match(leadsViewSource, /\{isAdmin && onOpenUnqualified && \(/);
  assert.match(leadsViewSource, /<span>Unqualified \(\{unqualifiedCount\}\)<\/span>/);
  assert.match(leadsViewSource, /\{isAdmin && onOpenDeleted && \(/);
  assert.match(leadsViewSource, /<span>Deleted leads \(\{deletedCount\}\)<\/span>/);
  assert.doesNotMatch(leadsViewSource, /onOpenUnqualified && unqualifiedCount > 0/);
  assert.doesNotMatch(leadsViewSource, /onOpenDeleted && deletedCount > 0/);
});

test('4. Non-admins cannot access Unqualified or Deleted Leads archive subviews', () => {
  assert.match(appSource, /\{isAdmin && page === 'unqualified_leads' && \(/);
  assert.match(appSource, /\{isAdmin && page === 'deleted_leads' && \(/);
  // Non-admin allowedPages includes only dashboard, leads, clients
  assert.match(appSource, /:\s*\['dashboard', 'leads', 'clients'\]/);
});

test('5. UnqualifiedLeadsView preserves filtering semantics, Back to Leads, and Lead Details row click', () => {
  assert.match(
    appSource,
    /const unqualifiedLeads = useMemo\(\(\) => leads\.filter\(\(l\) => !l\.deleted_at && \(l\.status === 'unqualified' \|\| l\.qualification_status === 'unqualified'\)\)/,
  );
  assert.match(appSource, /onBack=\{\(\) => handleNavigate\('leads'\)\}/);
  assert.match(unqualifiedSource, /Back to Leads/);
  assert.match(unqualifiedSource, /reasonFilter === 'All reasons' \|\| lead\.unqualified_reason === reasonFilter/);
  assert.match(unqualifiedSource, /onClick=\{\(\) => onSelect\(lead\)\}/);
  assert.doesNotMatch(appSource, /^function UnqualifiedLeadsPage\(/m);
});

test('6. DeletedLeadsView preserves filtering, quick Restore, Back to Leads, and centred detail modal with linked-client indicator', () => {
  assert.match(deletedSource, /Back to Leads/);
  assert.match(deletedSource, /source === 'All sources' \|\| lead\.source === source/);
  assert.match(deletedSource, /handleQuickRestore/);
  assert.match(deletedSource, /className="crm-deleted-modal-backdrop"/);
  assert.match(deletedSource, /className="crm-deleted-modal"/);
  assert.match(deletedSource, /role="dialog"/);
  assert.match(deletedSource, /aria-modal="true"/);
  assert.match(deletedSource, /if \(event\.key === 'Escape' && !restoring\) onClose\(\)/);
  assert.match(deletedSource, /if \(e\.target === e\.currentTarget && !restoring\) onClose\(\)/);
  assert.match(deletedSource, /Linked client in Clients/);
  assert.match(deletedSource, /Meta Locked/);
  assert.doesNotMatch(deletedSource, /lead-drawer/);
  assert.doesNotMatch(deletedSource, /permanent.*delete/i);
  assert.doesNotMatch(appSource, /^function DeletedLeadsPage\(/m);
  assert.doesNotMatch(appSource, /^function DeletedLeadDetail\(/m);
});

test('7. src/styles/lead-archives.css scopes all CSS selectors under .crm-lead-archive or .crm-deleted-modal', () => {
  const lines = archiveCssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.crm-lead-archive') &&
      !trimmed.startsWith('.crm-deleted-modal')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

console.log(`\nAll ${passed} Lead archive subview tests passed.`);
