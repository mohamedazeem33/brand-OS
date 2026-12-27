// ============================================================================
// Website Integrations Management Module Test Suite
//
// Directly transpiles and executes:
// - supabase/functions/website-admin/helpers.ts
// - supabase/functions/website-lead-intake/helpers.ts
// - src/lib/websiteIntegrations.ts
// and verifies SQL migration, RLS, admin Edge Function, intake DB-backed registry,
// specialization lock, UI components, and CSS scoping invariants.
// ============================================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function importTs(relPath) {
  const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
  const { code } = await transform(src, { loader: 'ts', format: 'esm', target: 'esnext' });
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
}

const adminHelpers = await importTs('supabase/functions/website-admin/helpers.ts');
const intakeHelpers = await importTs('supabase/functions/website-lead-intake/helpers.ts');
const uiLib = await importTs('src/lib/websiteIntegrations.ts');

const migSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261221170000_create_website_integrations.sql'),
  'utf8',
);
const adminIndexSrc = fs.readFileSync(
  path.join(repoRoot, 'supabase/functions/website-admin/index.ts'),
  'utf8',
);
const intakeIndexSrc = fs.readFileSync(
  path.join(repoRoot, 'supabase/functions/website-lead-intake/index.ts'),
  'utf8',
);
const settingsViewSrc = fs.readFileSync(
  path.join(repoRoot, 'src/components/settings/SettingsView.tsx'),
  'utf8',
);
const webintSectionSrc = fs.readFileSync(
  path.join(repoRoot, 'src/components/settings/WebsiteIntegrationsSection.tsx'),
  'utf8',
);
const webintCssSrc = fs.readFileSync(
  path.join(repoRoot, 'src/styles/website-integrations.css'),
  'utf8',
);

console.log('Running Website Integrations Management Module Tests...\n');

// 1. Public site key generation & domain/origin validation
{
  const keys = new Set();
  for (let i = 0; i < 50; i++) {
    const k = adminHelpers.generatePublicSiteKey();
    assert.match(k, /^site_[a-f0-9]{20}$/);
    keys.add(k);
  }
  assert.equal(keys.size, 50, 'Generated public site keys must be unique');

  // Accepts Vercel, Netlify, custom HTTPS, and localhost
  const validOrigins = adminHelpers.parseAndValidateOrigins(
    'https://rap.tahamedia.in/landing\nhttps://taha-rap.vercel.app, https://taha-rap.netlify.app, http://localhost:5173',
  );
  assert.equal(validOrigins.ok, true);
  assert.deepEqual(validOrigins.origins, [
    'https://rap.tahamedia.in',
    'https://taha-rap.vercel.app',
    'https://taha-rap.netlify.app',
    'http://localhost:5173',
  ]);
  assert.equal(validOrigins.primaryOrigin, 'https://rap.tahamedia.in');

  // Rejects wildcards, non-localhost http, credentials, invalid domains
  assert.equal(adminHelpers.parseAndValidateOrigins('https://*.vercel.app').ok, false);
  assert.equal(adminHelpers.parseAndValidateOrigins('*').ok, false);
  assert.equal(adminHelpers.parseAndValidateOrigins('http://example.com').ok, false);
  assert.equal(adminHelpers.parseAndValidateOrigins('https://user:pass@example.com').ok, false);
  assert.equal(adminHelpers.parseAndValidateOrigins('not-a-url').ok, false);
  assert.equal(adminHelpers.parseAndValidateOrigins('https://invalidhost').ok, false);
}
console.log('PASS 1: Public site key generation and exact origin validation verified');

// 2. Registered website specialization is locked (frontend cannot override)
{
  const pmConfig = intakeHelpers.mapDbRowToSiteConfig({
    site_key: 'site_11112222333344445555',
    name: 'RAP Landing Page',
    allowed_origins: ['https://rap.tahamedia.in'],
    default_specialization: 'performance_marketing',
    is_active: true,
  });
  const pbConfig = intakeHelpers.mapDbRowToSiteConfig({
    site_key: 'site_aaaa2222333344445555',
    name: 'PB Landing Page',
    allowed_origins: ['https://pb.tahamedia.in'],
    default_specialization: 'personal_branding',
    is_active: true,
  });
  const inactiveConfig = intakeHelpers.mapDbRowToSiteConfig({
    site_key: 'site_deadbeef000011112222',
    name: 'Deactivated LP',
    allowed_origins: ['https://old.tahamedia.in'],
    default_specialization: 'performance_marketing',
    is_active: false,
  });

  const registry = {
    'site_11112222333344445555': pmConfig,
    'site_aaaa2222333344445555': pbConfig,
    'site_deadbeef000011112222': inactiveConfig,
  };

  // Attempt to override specialization from frontend -> MUST stay performance_marketing!
  const attempt = intakeHelpers.validateWebsiteLeadPayload(
    {
      site_key: 'site_11112222333344445555',
      name: 'Aarav Mehta',
      phone: '+91 98765 43210',
      specialization: 'personal_branding',
      service: 'Personal Branding',
    },
    null,
    'sub-override-test',
    registry,
  );
  assert.equal(attempt.ok, true);
  assert.equal(
    attempt.data.specialization,
    'performance_marketing',
    'Frontend payload must NOT override registered website default_specialization',
  );

  // PB website routes to personal_branding
  const pbRes = intakeHelpers.validateWebsiteLeadPayload(
    { site_key: 'site_aaaa2222333344445555', name: 'Priya Nair', phone: '9876543210' },
    null,
    null,
    registry,
  );
  assert.equal(pbRes.ok, true);
  assert.equal(pbRes.data.specialization, 'personal_branding');

  // Inactive website rejected with 403
  const inactRes = intakeHelpers.validateWebsiteLeadPayload(
    { site_key: 'site_deadbeef000011112222', name: 'Aarav', phone: '9876543210' },
    null,
    null,
    registry,
  );
  assert.equal(inactRes.ok, false);
  assert.equal(inactRes.status, 403);
}
console.log('PASS 2: Registered website specialization lock and active/inactive gating verified');

// 3. Integration instructions & Claude prompt security content
{
  const prompt = uiLib.buildClaudeIntegrationPrompt(
    {
      id: 'w-1',
      name: 'RAP Q4 Landing',
      site_key: 'site_a1b2c3d4e5f60718293a',
      primary_origin: 'https://rap.tahamedia.in',
      allowed_origins: ['https://rap.tahamedia.in', 'https://taha-rap.vercel.app'],
      default_specialization: 'performance_marketing',
      description: 'Q4 paid search LP',
      is_active: true,
      created_by: 'u-1',
      updated_by: 'u-1',
      created_at: '2026-12-21T00:00:00Z',
      updated_at: '2026-12-21T00:00:00Z',
    },
    'Performance Marketing',
  );
  assert.match(prompt, /https:\/\/eoxqivrmoecbfzyygryb\.supabase\.co\/functions\/v1\/website-lead-intake/);
  assert.match(prompt, /site_a1b2c3d4e5f60718293a/);
  assert.match(prompt, /Idempotency-Key/);
  assert.match(prompt, /NEVER include any Supabase service-role key/i);
  assert.match(prompt, /201 Created/);
  assert.match(prompt, /429 Too Many Requests/);
}
console.log('PASS 3: Integration instructions and Claude prompt content verified');

// 4. Migration, RLS, admin Edge Function & DB-backed intake invariants
{
  assert.match(migSql, /CREATE TABLE IF NOT EXISTS public\.website_integrations/);
  assert.match(migSql, /ALTER TABLE public\.website_integrations ENABLE ROW LEVEL SECURITY/);
  assert.match(migSql, /REVOKE ALL ON public\.website_integrations FROM PUBLIC, anon, authenticated/);
  assert.match(migSql, /GRANT SELECT ON public\.website_integrations TO authenticated/);
  assert.doesNotMatch(migSql, /GRANT[^;]*(?:INSERT|UPDATE|DELETE)[^;]*ON public\.website_integrations TO (?:authenticated|anon|PUBLIC)/i);
  assert.match(migSql, /USING \(public\.is_admin\(\)\)/);
  assert.match(migSql, /Website integrations cannot be deleted/);
  assert.match(migSql, /Website site_key is immutable once created/);

  assert.match(adminIndexSrc, /requireAdmin/);
  assert.match(adminIndexSrc, /action === "create"/);
  assert.match(adminIndexSrc, /action === "update"/);
  assert.match(adminIndexSrc, /action === "toggle_active"/);
  assert.match(adminIndexSrc, /error\.code === "23505"/);

  assert.match(intakeIndexSrc, /\.from\("website_integrations"\)/);
  assert.match(intakeIndexSrc, /submit_website_lead_atomic/);
  assert.doesNotMatch(
    intakeIndexSrc,
    /WEBSITE_LEAD_SITES_JSON/,
    'website-lead-intake must NOT fall back to legacy WEBSITE_LEAD_SITES_JSON secret',
  );
  assert.doesNotMatch(
    intakeIndexSrc,
    /WEBSITE_LEAD_ALLOWED_ORIGINS/,
    'website-lead-intake must enforce per-site DB allowed_origins without global env bypass',
  );
}
console.log('PASS 4: Migration RLS, website-admin auth, and DB-backed intake invariants verified');

// 5. UI integration and strict CSS scoping
{
  assert.match(settingsViewSrc, /WebsiteIntegrationsSection/);
  assert.match(settingsViewSrc, /Website Integrations/);
  assert.match(webintSectionSrc, /supabase\.functions\.invoke\('website-admin'/);
  assert.doesNotMatch(webintSectionSrc, /\.from\('website_integrations'\)\s*\.(?:insert|update|delete)/);

  const lines = webintCssSrc.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (!trimmed.startsWith('.crm-webint')) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join(', ')}`);
}
console.log('PASS 5: UI wiring, server-only mutations, and CSS scoping verified');

console.log('\nALL WEBSITE INTEGRATIONS MODULE TESTS PASSED (5/5).\n');
