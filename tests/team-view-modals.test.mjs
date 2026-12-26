import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const teamViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'team', 'TeamView.tsx'),
  'utf8',
);
const teamModalsSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'team', 'TeamModals.tsx'),
  'utf8',
);
const teamCssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'team.css'),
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

test('1. Team page is admin-only in App.tsx and wires TeamView and topbar-team', () => {
  assert.match(appSource, /import \{ TeamView \} from '@\/components\/team\/TeamView'/);
  assert.match(appSource, /\{ id: 'team', label: 'Team', icon: UserRound, adminOnly: true \}/);
  assert.match(appSource, /page === 'team' \? 'topbar topbar-team'/);
  assert.match(appSource, /\{isAdmin && page === 'team' && \(\s*<TeamView/);
  assert.doesNotMatch(appSource, /^function TeamPage\(/m);
  assert.doesNotMatch(appSource, /^function AddEmployeeModal\(/m);
  assert.doesNotMatch(appSource, /^function EmployeeActionDrawer\(/m);
  assert.doesNotMatch(appSource, /^function ConfirmDialog\(/m);
});

test('2. TeamView preserves search, role and status filters, conditional Clear filters, and 4-column table without placeholder Created column', () => {
  assert.match(teamViewSource, /roleFilter === 'All roles' \|\| e\.role === roleFilter/);
  assert.match(
    teamViewSource,
    /statusFilter === 'All status' \|\| \(statusFilter === 'Active' \? e\.is_active : !e\.is_active\)/,
  );
  assert.match(teamViewSource, /\{hasActiveFilters && \(/);
  assert.match(teamViewSource, /Clear filters/);
  assert.match(teamViewSource, /<th>Member<\/th>/);
  assert.match(teamViewSource, /<th>Role &amp; Pool<\/th>/);
  assert.match(teamViewSource, /<th>Status<\/th>/);
  assert.match(teamViewSource, /<th className="align-right">Action<\/th>/);
  assert.doesNotMatch(teamViewSource, /<th>Created<\/th>|Team member/);
});

test('3. TeamView displays active/inactive status, sales specialization pool, and keeps admin accounts read-only', () => {
  assert.match(teamViewSource, /member\.is_active \? 'Active' : 'Inactive'/);
  assert.match(teamViewSource, /\{member\.role === 'sales' && \(/);
  assert.match(teamViewSource, /specializationLabels\[member\.specialization\]/);
  assert.match(teamViewSource, /'No Pool'/);
  assert.match(teamViewSource, /\{isAdmin && member\.role !== 'admin' \? \(/);
  assert.match(teamViewSource, /<span className="crm-team-dash">—<\/span>/);
});

test('4. callTeamAdmin preserves exact HTTP methods, auth headers, payloads, and Edge Function endpoint', () => {
  assert.match(
    teamModalsSource,
    /const method = action === 'create' \? 'POST' : action === 'delete_employee' \? 'DELETE' : 'PATCH'/,
  );
  assert.match(
    teamModalsSource,
    /fetch\(`\$\{import\.meta\.env\.VITE_SUPABASE_URL\}\/functions\/v1\/team-admin`/,
  );
  assert.match(teamModalsSource, /Authorization: `Bearer \$\{session\.access_token\}`/);
  assert.match(teamModalsSource, /apikey: import\.meta\.env\.VITE_SUPABASE_ANON_KEY/);
  assert.match(
    teamModalsSource,
    /body: JSON\.stringify\(action === 'create' \? payload : \{ action, \.\.\.payload \}\)/,
  );
});

test('5. AddEmployeeModal uses centred modal, preserves invite & temp_password fallback + Copy button, and sales-only specialization', () => {
  assert.match(teamModalsSource, /className="crm-team-modal-backdrop"/);
  assert.match(teamModalsSource, /className="crm-team-modal"/);
  assert.doesNotMatch(teamModalsSource, /lead-drawer/);
  assert.match(teamModalsSource, /\{role === 'sales' && \(/);
  assert.match(teamModalsSource, /specialization: role === 'sales' \? specialization \|\| null : null/);
  assert.match(teamModalsSource, /Invitation sent\./);
  assert.match(teamModalsSource, /Account created with a temporary password\./);
  assert.match(teamModalsSource, /navigator\.clipboard/);
  assert.match(teamModalsSource, /if \(event\.key === 'Escape' && !saving\)/);
  assert.match(teamModalsSource, /if \(e\.target === e\.currentTarget && !saving\) handleDismiss\(\)/);
});

test('6. ManageEmployeeModal organizes all 4 sections and TeamConfirmModal preserves all 4 confirmations with danger treatment and dismissal guards', () => {
  assert.match(teamModalsSource, /Member &amp; Role/);
  assert.match(teamModalsSource, /Lead Routing Pool/);
  assert.match(teamModalsSource, /Account Access/);
  assert.match(teamModalsSource, /Danger Zone/);
  assert.match(teamModalsSource, /onConfirm\('set_role', selectedRole\)/);
  assert.match(teamModalsSource, /onConfirm\('set_specialization', nextSpec\)/);
  assert.match(teamModalsSource, /onConfirm\('toggle_active', !profile\.is_active\)/);
  assert.match(teamModalsSource, /onConfirm\('delete_employee', ''\)/);

  // Confirmations and danger delete dialog
  assert.match(teamModalsSource, /if \(state\.action === 'delete_employee'\)/);
  assert.match(teamModalsSource, /Delete Employee Account/);
  assert.match(teamModalsSource, /Delete permanently/);
  assert.match(teamModalsSource, /Their current sales specialization will be cleared\./);
  assert.match(teamModalsSource, /Existing leads assigned to them will not change\./);
  assert.match(teamModalsSource, /if \(event\.key === 'Escape' && !working\) onCancel\(\)/);
  assert.match(teamModalsSource, /if \(e\.target === e\.currentTarget && !working\) onCancel\(\)/);
});

test('7. src/styles/team.css scopes all CSS selectors under .topbar.topbar-team, .crm-team, or .crm-team-modal', () => {
  const lines = teamCssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.topbar.topbar-team') &&
      !trimmed.startsWith('.crm-team') &&
      !trimmed.startsWith('.crm-team-modal')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

test('8. Team UI supports Both salesperson specialization while keeping Settings source pools strictly PM/PB', () => {
  assert.match(
    teamModalsSource,
    /export type TeamSalesSpecialization = 'performance_marketing' \| 'personal_branding' \| 'both'/,
  );
  assert.match(appSource, /id: 'both', label: 'Both \(PM & PB\)'/);
  assert.match(appSource, /salesSpecializations=\{salespersonSpecializations\}/);
  assert.match(appSource, /specializationLabels=\{salespersonSpecializationLabels\}/);
  assert.match(appSource, /<SettingsView[\s\S]*?salesSpecializations=\{salesSpecializations\}/);
  assert.match(appSource, /<SettingsView[\s\S]*?specializationLabels=\{specializationLabels\}/);
  const settingsViewSource = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'settings', 'SettingsView.tsx'),
    'utf8',
  );
  assert.match(
    settingsViewSource,
    /p\.specialization === 'performance_marketing' \|\| p\.specialization === 'both'/,
  );
  assert.match(
    settingsViewSource,
    /p\.specialization === 'personal_branding' \|\| p\.specialization === 'both'/,
  );
});

console.log(`\nAll ${passed} Team view & modal tests passed.`);
