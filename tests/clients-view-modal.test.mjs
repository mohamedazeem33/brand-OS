import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const clientsViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'clients', 'ClientsView.tsx'),
  'utf8',
);
const clientModalsSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'clients', 'ClientModals.tsx'),
  'utf8',
);
const clientsCssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'clients.css'),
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

test('ClientsView renders all five status tabs with counts', () => {
  assert.match(clientsViewSource, /\{\s*value:\s*'All status',\s*label:\s*'All'\s*\}/);
  assert.match(clientsViewSource, /\{\s*value:\s*'active',\s*label:\s*'Active'\s*\}/);
  assert.match(clientsViewSource, /\{\s*value:\s*'onboarding',\s*label:\s*'Onboarding'\s*\}/);
  assert.match(clientsViewSource, /\{\s*value:\s*'paused',\s*label:\s*'Paused'\s*\}/);
  assert.match(clientsViewSource, /\{\s*value:\s*'churned',\s*label:\s*'Churned'\s*\}/);
  assert.match(clientsViewSource, /crm-clients-tab-count/);
});

test('ClientsView preserves search across name, company, phone, email, service plus source filter and conditional Clear filters', () => {
  assert.match(
    clientsViewSource,
    /\[c\.name,\s*c\.company_name \?\? '',\s*c\.phone,\s*c\.email \?\? '',\s*c\.service\]/,
  );
  assert.match(clientsViewSource, /sourceFilter === 'All sources' \|\| c\.source === sourceFilter/);
  assert.match(
    clientsViewSource,
    /hasActiveFilters =\s*query\.trim\(\)\.length > 0 \|\| statusFilter !== 'All status' \|\| sourceFilter !== 'All sources'/,
  );
  assert.match(clientsViewSource, /\{hasActiveFilters && \(/);
  assert.match(clientsViewSource, /Clear filters/);
});

test('ClientsView cards display only the 7 essential fields and open Client Details on click', () => {
  assert.match(clientsViewSource, /onClick=\{\(\) => onSelect\(client\)\}/);
  assert.match(clientsViewSource, /\{client\.name\}/);
  assert.match(clientsViewSource, /\{client\.company_name && \(/);
  assert.match(clientsViewSource, /clientStatusLabels\[client\.status\]/);
  assert.match(clientsViewSource, /\{client\.service\}/);
  assert.match(clientsViewSource, /ownerName/);
  assert.match(clientsViewSource, /\{client\.source\}/);
  assert.match(clientsViewSource, /formatReceived\(client\.created_at\)/);
  assert.doesNotMatch(clientsViewSource, /deleteClient|Delete client/i);
});

test('ClientsView preserves error, loading, empty, and filtered-empty states', () => {
  assert.match(clientsViewSource, /We couldn&apos;t load your clients/);
  assert.match(clientsViewSource, /Loading your clients…/);
  assert.match(clientsViewSource, /No clients yet/);
  assert.match(clientsViewSource, /No matching clients/);
});

test('ClientCreateModal and ClientDetailModal use centred dialog modals with safe Escape and backdrop closing', () => {
  assert.match(clientModalsSource, /className="crm-client-modal-backdrop"/);
  assert.match(clientModalsSource, /className="crm-client-modal"/);
  assert.match(clientModalsSource, /role="dialog"/);
  assert.match(clientModalsSource, /aria-modal="true"/);
  assert.match(clientModalsSource, /if \(event\.key === 'Escape' && !saving\) onClose\(\)/);
  assert.match(clientModalsSource, /if \(e\.target === e\.currentTarget && !saving\) onClose\(\)/);
  assert.doesNotMatch(clientModalsSource, /lead-drawer/);
  assert.doesNotMatch(clientModalsSource, /deleteClient|Delete client/i);
});

test('ClientDetailModal fixes stale form state when switching clients and preserves linked lead indicator', () => {
  assert.match(clientModalsSource, /useEffect\(\(\) => \{\s*setForm\(toFormState\(client\)\);/);
  assert.match(clientModalsSource, /setEditing\(false\)/);
  assert.match(clientModalsSource, /\{client\.lead_id && \(/);
  assert.match(clientModalsSource, /Converted from lead/);
});

test('ClientModals preserve admin vs non-admin salesperson assignment rules', () => {
  assert.match(clientModalsSource, /assigned_to:\s*profile\.role === 'admin' \? null : profile\.id/);
  assert.match(clientModalsSource, /profile\.role === 'admin' \? \(/);
  assert.match(clientModalsSource, /<select value=\{profile\.id\} disabled>/);
  assert.match(clientModalsSource, /\{profile\.full_name\} \(You\)/);
});

test('App.tsx wires ClientsView, ClientCreateModal, ClientDetailModal with key={selectedClient.id}, and topbar-clients', () => {
  assert.match(appSource, /import \{ ClientsView \} from '@\/components\/clients\/ClientsView'/);
  assert.match(
    appSource,
    /import \{ ClientCreateModal, ClientDetailModal \} from '@\/components\/clients\/ClientModals'/,
  );
  assert.match(appSource, /page === 'clients' \? 'topbar topbar-clients'/);
  assert.match(appSource, /\{page === 'clients' && \(\s*<ClientsView/);
  assert.match(appSource, /\{showAddClient && \(\s*<ClientCreateModal/);
  assert.match(
    appSource,
    /\{selectedClient && \(\s*<ClientDetailModal\s+key=\{selectedClient\.id\}/,
  );
  assert.doesNotMatch(appSource, /^function ClientsPage\(/m);
  assert.doesNotMatch(appSource, /^function ClientModal\(/m);
  assert.doesNotMatch(appSource, /^function ClientDetail\(/m);
  assert.match(appSource, /^function ConvertedLeadsView\(/m);
  assert.match(appSource, /const saveClient = async \(form: ClientForm, id\?: string\)/);
});

test('src/styles/clients.css scopes all selectors under .topbar.topbar-clients, .crm-clients, or .crm-client-modal', () => {
  const lines = clientsCssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.topbar.topbar-clients') &&
      !trimmed.startsWith('.crm-clients') &&
      !trimmed.startsWith('.crm-client-modal')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

console.log(`\nAll ${passed} Clients view & modal tests passed.`);
