// ============================================================================
// Website Lead Intake Unit, Security & Regression Test Suite
//
// Directly transpiles and executes:
// - supabase/functions/website-lead-intake/helpers.ts
// - src/lib/websiteAttribution.ts
// and verifies migration, Edge Function, UI, and Meta regression invariants.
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

const helpers = await importTs('supabase/functions/website-lead-intake/helpers.ts');
const attribution = await importTs('src/lib/websiteAttribution.ts');

const migrationSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261221120000_website_lead_intake.sql'),
  'utf8',
);
const edgeIndexSrc = fs.readFileSync(
  path.join(repoRoot, 'supabase/functions/website-lead-intake/index.ts'),
  'utf8',
);
const appSrc = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');
const leadsViewSrc = fs.readFileSync(path.join(repoRoot, 'src/components/leads/LeadsView.tsx'), 'utf8');
const clientsViewSrc = fs.readFileSync(path.join(repoRoot, 'src/components/clients/ClientsView.tsx'), 'utf8');
const leadSourcesCardSrc = fs.readFileSync(path.join(repoRoot, 'src/components/dashboard/LeadSourcesCard.tsx'), 'utf8');

console.log('Running Website Lead Intake Tests...\n');

// 1. Site registry parsing & Origin allowlist security
{
  assert.equal(helpers.parseSitesRegistry(''), null);
  assert.equal(helpers.parseSitesRegistry('{bad json'), null);
  assert.equal(helpers.parseSitesRegistry('{}'), null);

  const registry = helpers.parseSitesRegistry(JSON.stringify({
    'taha-rap-lp': {
      label: 'RAP Performance LP',
      allowed_origins: [
        'https://tahamedia.in',
        'https://lp.tahamedia.in/',
        'http://evil.example.com', // rejected (non-localhost http)
        'https://user:pass@tahamedia.in', // rejected (credentials)
        'http://localhost:5173', // allowed local dev
      ],
      default_specialization: 'performance_marketing',
      default_service: 'Performance Marketing',
      active: true,
    },
    'taha-pb-lp': {
      label: 'Personal Branding LP',
      allowed_origins: ['https://pb.tahamedia.in'],
      default_specialization: 'personal_branding',
      active: true,
    },
    'disabled-lp': {
      allowed_origins: ['https://old.tahamedia.in'],
      active: false,
    },
  }));

  assert.ok(registry);
  assert.deepEqual(registry['taha-rap-lp'].allowed_origins, [
    'https://tahamedia.in',
    'https://lp.tahamedia.in',
    'http://localhost:5173',
  ]);

  const globalAllow = helpers.parseOriginAllowlist('https://global.tahamedia.in');
  assert.equal(helpers.isOriginAllowedForSite('https://tahamedia.in', registry['taha-rap-lp'], globalAllow), 'https://tahamedia.in');
  assert.equal(helpers.isOriginAllowedForSite('https://tahamedia.in.evil.com', registry['taha-rap-lp'], globalAllow), null);
  assert.equal(helpers.isOriginAllowedForSite('https://pb.tahamedia.in', registry['taha-rap-lp'], globalAllow), null);
  assert.equal(helpers.isOriginAllowedForSite('http://localhost:5173', registry['taha-rap-lp'], globalAllow), 'http://localhost:5173');
  assert.equal(helpers.isOriginAllowedAny('https://old.tahamedia.in', registry, new Set()), null, 'Inactive site origins must not pass preflight');
}
console.log('PASS 1: Site registry parsing and strict Origin allowlist checks verified');

// 2. Payload validation, phone normalization, and specialization routing
{
  const registry = helpers.parseSitesRegistry(JSON.stringify({
    'taha-rap-lp': {
      label: 'RAP LP',
      allowed_origins: ['https://tahamedia.in'],
      default_specialization: 'performance_marketing',
      default_service: 'Performance Marketing',
      active: true,
    },
    'taha-generic-lp': {
      label: 'Generic LP',
      allowed_origins: ['https://tahamedia.in'],
      active: true,
    },
    'inactive-lp': {
      allowed_origins: ['https://tahamedia.in'],
      active: false,
    },
  }));

  // Phone normalization parity with meta-lead-webhook
  assert.equal(helpers.normalizeLeadPhone('+91 98765 43210'), '9876543210');
  assert.equal(helpers.normalizeLeadPhone('09876543210'), '9876543210');
  assert.equal(helpers.normalizeLeadPhone('0091-9876543210'), '9876543210');
  assert.equal(helpers.isMatchablePhone('12345', helpers.normalizeLeadPhone('12345')), false);
  assert.equal(helpers.isMatchablePhone('+971 50 123 4567', helpers.normalizeLeadPhone('+971 50 123 4567')), true);

  // Unregistered / inactive site_key rejected with 403
  const unreg = helpers.validateWebsiteLeadPayload({ site_key: 'unknown', name: 'Aarav', phone: '9876543210' }, null, null, registry);
  assert.equal(unreg.ok, false);
  assert.equal(unreg.status, 403);

  const inact = helpers.validateWebsiteLeadPayload({ site_key: 'inactive-lp', name: 'Aarav', phone: '9876543210' }, null, null, registry);
  assert.equal(inact.ok, false);
  assert.equal(inact.status, 403);

  // Invalid phone / email / name rejected with 400
  assert.equal(helpers.validateWebsiteLeadPayload({ site_key: 'taha-rap-lp', name: 'A', phone: '9876543210' }, null, null, registry).ok, false);
  assert.equal(helpers.validateWebsiteLeadPayload({ site_key: 'taha-rap-lp', name: 'Aarav', phone: '12345' }, null, null, registry).ok, false);
  assert.equal(helpers.validateWebsiteLeadPayload({ site_key: 'taha-rap-lp', name: 'Aarav', phone: '9876543210', email: 'bad-email' }, null, null, registry).ok, false);

  // Valid payload inherits site default specialization & builds clean website_metadata
  const valid = helpers.validateWebsiteLeadPayload(
    {
      site_key: 'taha-rap-lp',
      name: '  Aarav Mehta ',
      phone: '+91 98765 43210',
      email: 'AARAV@Example.COM ',
      landing_page: 'rap-q4',
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'rap-search',
      page_url: 'https://tahamedia.in/rap?utm_source=google',
      message: 'Looking for performance marketing.',
      custom_fields: { 'Monthly Budget': '₹1L - ₹3L', 'Channels': ['Meta', 'Google'] },
    },
    null,
    'sub-12345678',
    registry,
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.data.name, 'Aarav Mehta');
  assert.equal(valid.data.normalizedPhone, '9876543210');
  assert.equal(valid.data.email, 'aarav@example.com');
  assert.equal(valid.data.specialization, 'performance_marketing');
  assert.equal(valid.data.service, 'Performance Marketing');
  assert.equal(valid.data.clientIdempotencyKey, 'web:taha-rap-lp:sub-12345678');
  assert.equal(valid.data.websiteMetadata.campaign, 'rap-search');
  assert.equal(valid.data.websiteMetadata.specialization_pool, 'Performance Marketing');
  assert.equal(valid.data.websiteMetadata.custom_fields.length, 2);

  // Generic site derives specialization from canonical service
  const derived = helpers.validateWebsiteLeadPayload(
    { site_key: 'taha-generic-lp', name: 'Priya Nair', phone: '9876501234', service: 'Personal Branding' },
    null,
    null,
    registry,
  );
  assert.equal(derived.ok, true);
  assert.equal(derived.data.specialization, 'personal_branding');
}
console.log('PASS 2: Payload validation, phone normalization, and specialization routing verified');

// 3. Honeypot & idempotency key derivation
{
  assert.equal(helpers.isHoneypotTriggered({ name: 'Test' }), false);
  assert.equal(helpers.isHoneypotTriggered({ name: 'Test', hp: '' }), false);
  assert.equal(helpers.isHoneypotTriggered({ name: 'Test', hp: 'http://spam.bot' }), true);
  assert.equal(helpers.isHoneypotTriggered({ name: 'Test', website: 'bot' }), true);

  const explicit = await helpers.resolveIdempotencyKey({
    siteKey: 'taha-rap-lp',
    normalizedPhone: '9876543210',
    service: 'Performance Marketing',
    clientIdempotencyKey: 'web:taha-rap-lp:uuid-1234',
  });
  assert.equal(explicit, 'web:taha-rap-lp:uuid-1234');

  const auto1 = await helpers.resolveIdempotencyKey(
    { siteKey: 'taha-rap-lp', normalizedPhone: '9876543210', service: 'Performance Marketing', clientIdempotencyKey: null },
    1_700_000_000_000,
  );
  const auto2 = await helpers.resolveIdempotencyKey(
    { siteKey: 'taha-rap-lp', normalizedPhone: '9876543210', service: 'Performance Marketing', clientIdempotencyKey: null },
    1_700_000_030_000, // 30s later (same 10-min bucket)
  );
  const auto3 = await helpers.resolveIdempotencyKey(
    { siteKey: 'taha-rap-lp', normalizedPhone: '9876543210', service: 'Performance Marketing', clientIdempotencyKey: null },
    1_700_000_700_000, // >10m later (new bucket)
  );
  assert.equal(auto1, auto2, 'Repeated submission within 10-minute bucket produces same fallback key');
  assert.notEqual(auto1, auto3, 'Submission in a later 10-minute bucket produces a new key');
}
console.log('PASS 3: Honeypot detection and deterministic idempotency key derivation verified');

// 4. Frontend websiteAttribution normalizer sanitizes unsafe URLs and empty payloads
{
  assert.equal(attribution.normalizeWebsiteAttribution(null), null);
  assert.equal(attribution.normalizeWebsiteAttribution({}), null);
  const clean = attribution.normalizeWebsiteAttribution({
    site_key: 'taha-rap-lp',
    site_label: 'RAP Landing',
    campaign: 'q4-rap',
    page_url: 'javascript:alert(1)', // must be stripped!
    utm_source: 'google',
    custom_fields: [{ label: 'Budget', value: '₹2L' }, { label: '', value: 'ignored' }],
  });
  assert.ok(clean);
  assert.equal(clean.page_url, null, 'Non-http(s) URLs must be rejected');
  assert.equal(clean.campaign, 'q4-rap');
  assert.equal(clean.custom_fields.length, 1);
}
console.log('PASS 4: Website attribution normalizer sanitizes unsafe URLs and preserves fields');

// 5. SQL migration invariants (additive, protects website_metadata & preserves Meta guards)
{
  assert.match(migrationSql, /leads_source_check[\s\S]*?'Website'/);
  assert.match(migrationSql, /clients_source_check[\s\S]*?'Website'/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS idempotency_key text DEFAULT NULL/);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS website_metadata jsonb DEFAULT NULL/);
  assert.match(migrationSql, /CREATE UNIQUE INDEX IF NOT EXISTS leads_idempotency_key_idx[\s\S]*?WHERE idempotency_key IS NOT NULL/);
  assert.match(migrationSql, /OLD\.meta_lead_id IS NOT NULL AND NEW\.source IS DISTINCT FROM OLD\.source/);
  assert.match(migrationSql, /NEW\.meta_form_responses IS DISTINCT FROM OLD\.meta_form_responses/);
  assert.match(migrationSql, /NEW\.website_metadata IS DISTINCT FROM OLD\.website_metadata/);
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS public\.website_lead_rate_limits/);
  assert.match(migrationSql, /ALTER TABLE public\.website_lead_rate_limits ENABLE ROW LEVEL SECURITY/);
  assert.match(migrationSql, /REVOKE ALL ON public\.website_lead_rate_limits FROM PUBLIC, anon, authenticated/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.check_website_lead_rate_limit\(/);
  assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.check_website_lead_rate_limit\(text, integer, integer\) FROM PUBLIC, anon, authenticated/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.create_website_lead_atomic\(/);
  assert.match(migrationSql, /REVOKE ALL ON FUNCTION public\.create_website_lead_atomic\(text, text, text, text, text, text, jsonb, text, text, integer, integer\) FROM PUBLIC, anon, authenticated/);

  // Regression guard: create_website_lead_atomic must enforce strict order:
  // idempotency lock -> idempotency EXISTS check -> phone rate limit -> assign_next_salesperson
  // and return only (created, duplicate, rate_limited) with no PII/IDs
  const atomicStart = migrationSql.indexOf('CREATE OR REPLACE FUNCTION public.create_website_lead_atomic(');
  const atomicSql = migrationSql.slice(atomicStart);
  const idempLockPos = atomicSql.indexOf("pg_advisory_xact_lock(hashtext('website_lead_idemp:'");
  const existsPos = atomicSql.indexOf('WHERE idempotency_key = v_clean_key');
  const phoneRlInsidePos = atomicSql.indexOf('public.check_website_lead_rate_limit(');
  const assignPos = atomicSql.indexOf('public.assign_next_salesperson(p_specialization)');
  assert.ok(
    idempLockPos > 0 && existsPos > idempLockPos && phoneRlInsidePos > existsPos && assignPos > phoneRlInsidePos,
    'Order inside RPC must be: idempotency lock -> EXISTS check -> phone rate limit -> assign_next_salesperson',
  );
  assert.match(atomicSql, /RETURNS TABLE \(\s*created boolean,\s*duplicate boolean,\s*rate_limited boolean\s*\)/);
  assert.match(atomicSql, /'Website'/);
}
console.log('PASS 5: SQL migration schema, atomic RPC, protection triggers, and rate-limit RLS invariants verified');

// 6. Edge Function & CRM UI integration invariants (zero Meta regressions)
{
  assert.match(edgeIndexSrc, /create_website_lead_atomic/);
  assert.match(edgeIndexSrc, /check_website_lead_rate_limit/);
  assert.doesNotMatch(edgeIndexSrc, /Access-Control-Allow-Origin":\s*"\*"/);

  // Regression guard: Edge Function must run IP rate limit -> idempotency pre-check -> atomic RPC (with phone bucket)
  const ipRlPos = edgeIndexSrc.indexOf('p_bucket_key: `ip:');
  const idempPrePos = edgeIndexSrc.indexOf('.eq("idempotency_key", idempotencyKey)');
  const atomicCallPos = edgeIndexSrc.indexOf('"create_website_lead_atomic"');
  const phoneBucketArgPos = edgeIndexSrc.indexOf('p_phone_bucket_key:');
  assert.ok(
    ipRlPos > 0 && idempPrePos > ipRlPos && atomicCallPos > idempPrePos && phoneBucketArgPos > atomicCallPos,
    'Order must be: IP rate limit -> idempotency pre-check -> create_website_lead_atomic(p_phone_bucket_key)',
  );
  assert.match(edgeIndexSrc, /resultRow\?\.rate_limited/);

  assert.match(appSrc, /'Website'/);
  assert.match(appSrc, /aria-label="Website Attribution"/);
  assert.match(appSrc, /normalizeWebsiteAttribution/);
  assert.match(leadsViewSrc, /source === 'Website'/);
  assert.match(clientsViewSrc, /'Website'/);
  assert.match(leadSourcesCardSrc, /source: 'Website'/);
}
console.log('PASS 6: Edge Function security invariants and CRM UI Website integration verified');

console.log('\nALL WEBSITE LEAD INTAKE TESTS PASSED (6/6).\n');
