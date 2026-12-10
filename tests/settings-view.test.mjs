import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const settingsViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'settings', 'SettingsView.tsx'),
  'utf8',
);
const metaFormsSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'settings', 'MetaFormsSection.tsx'),
  'utf8',
);
const settingsCssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'settings.css'),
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

test('1. Settings page is admin-only in App.tsx and wires SettingsView, topbar-settings, dirty guard, and branding callback', () => {
  assert.match(appSource, /import \{ SettingsView \} from '@\/components\/settings\/SettingsView'/);
  assert.match(appSource, /\{ id: 'settings', label: 'Settings', icon: Settings, adminOnly: true \}/);
  assert.match(appSource, /page === 'settings' \? 'topbar topbar-settings'/);
  assert.match(appSource, /\{isAdmin && page === 'settings' && \(\s*<SettingsView/);
  assert.match(appSource, /onDirtyChange=\{setHasUnsavedSettings\}/);
  assert.match(appSource, /onAgencyBrandingChange=\{onAgencyBrandingChange\}/);
  assert.match(appSource, /if \(page === 'settings' && hasUnsavedSettings && targetPage !== 'settings'\)/);
  assert.doesNotMatch(appSource, /^function SettingsPage\(/m);
});

test('2. Agency Profile preserves 5MB limit, allowed file types, storage upload, revert/remove/undo, and agency_settings update', () => {
  assert.match(settingsViewSource, /5 \* 1024 \* 1024/);
  assert.match(
    settingsViewSource,
    /\['image\/png', 'image\/jpeg', 'image\/webp', 'image\/svg\+xml'\]/,
  );
  assert.match(settingsViewSource, /\.from\('agency-assets'\)/);
  assert.match(settingsViewSource, /const filePath = `branding\/\$\{fileName\}`/);
  assert.match(settingsViewSource, /\.from\('agency_settings'\)\s*\.update\(\{/);
  assert.match(settingsViewSource, /onAgencyBrandingChange\?\.\(\{/);
  assert.match(settingsViewSource, /handleRevertLogo/);
  assert.match(settingsViewSource, /handleRemoveLogo/);
  assert.match(settingsViewSource, /Remove Custom Logo/);
  assert.match(settingsViewSource, /Undo/);
});

test('3. SettingsView preserves dirty-state detection, tab switch guard, and centred discard confirmation modal', () => {
  assert.match(settingsViewSource, /const isProfileDirty = useMemo\(/);
  assert.match(settingsViewSource, /onDirtyChange\?\.\(isProfileDirty\)/);
  assert.match(settingsViewSource, /if \(isProfileDirty\) setShowCancelModal\(true\)/);
  assert.match(settingsViewSource, /Unsaved Changes/);
  assert.match(settingsViewSource, /Discard unsaved changes\?/);
  assert.match(settingsViewSource, /className="crm-settings-modal-backdrop"/);
  assert.match(settingsViewSource, /if \(event\.key === 'Escape' && !saving\)/);
  assert.match(settingsViewSource, /if \(e\.target === e\.currentTarget && !saving\) setShowCancelModal\(false\)/);
});

test('4. MetaFormsSection preserves all 6 team-admin PATCH invocations in exact order', () => {
  const invokeMatches = [
    ...metaFormsSource.matchAll(/supabase\.functions\.invoke\('team-admin',\s*\{([\s\S]*?)\}\);/g),
  ];
  assert.equal(invokeMatches.length, 6);
  const expectedActions = [
    'verify_and_register_meta_form',
    'set_meta_form_specialization',
    'verify_and_register_meta_form',
    'set_meta_form_status',
    'rename_meta_form',
    'remove_meta_form',
  ];
  invokeMatches.forEach((match, idx) => {
    assert.match(match[1], /method:\s*'PATCH'/);
    assert.match(match[1], new RegExp(`action:\\s*'${expectedActions[idx]}'`));
  });
});

test('5. MetaFormsSection preserves URL parsing, specialization pool counts, empty-pool warnings, unsigned restrictions, and inline rename', () => {
  assert.match(metaFormsSource, /parseMetaInstantFormUrl\(instantFormLink\)/);
  assert.match(metaFormsSource, /Detected Form ID:/);
  assert.match(metaFormsSource, /poolCounts\[spec\.id\]/);
  assert.match(metaFormsSource, /poolCounts\[instantFormSpecialization\] === 0/);
  assert.match(metaFormsSource, /disabled=\{isBusy \|\| !isSigned\}/);
  assert.match(metaFormsSource, /handleSaveRename\(formItem\.id\)/);
  assert.match(metaFormsSource, /Cryptographic Whitelist Protection/);
});

test('6. Remove Meta form uses centred confirmation modal instead of window.confirm with safe dismissal guards', () => {
  assert.doesNotMatch(metaFormsSource, /window\.confirm/);
  assert.match(metaFormsSource, /setPendingRemoveForm\(formItem\)/);
  assert.match(metaFormsSource, /Remove Meta Instant Form\?/);
  assert.match(metaFormsSource, /pendingRemoveForm\.name/);
  assert.match(metaFormsSource, /pendingRemoveForm\.id/);
  assert.match(metaFormsSource, /onClick=\{handleConfirmRemoveForm\}/);
  assert.match(metaFormsSource, /if \(event\.key === 'Escape' && !isRemovingPending\)/);
  assert.match(metaFormsSource, /if \(e\.target === e\.currentTarget && !isRemovingPending\)/);
});

test('7. src/styles/settings.css scopes all CSS selectors under .topbar.topbar-settings, .crm-settings, or .crm-settings-modal', () => {
  const lines = settingsCssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.topbar.topbar-settings') &&
      !trimmed.startsWith('.crm-settings') &&
      !trimmed.startsWith('.crm-settings-modal')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

console.log(`\nAll ${passed} Settings view & Meta forms tests passed.`);
