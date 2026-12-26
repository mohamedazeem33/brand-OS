// Isolated disposable PostgreSQL 16 integration test for Website Lead Intake.
// Requires local Docker. ZERO connection to production Supabase.
// Automatically creates and removes its own disposable postgres:16-alpine container.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const CONTAINER = 'brand-os-website-lead-pg16-test';
const migSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261221120000_website_lead_intake.sql'),
  'utf8',
);
const registryMigSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261221170000_create_website_integrations.sql'),
  'utf8',
);
const bothSpecMigSql = fs.readFileSync(
  path.join(repoRoot, 'supabase/migrations/20261226230000_add_both_salesperson_specialization.sql'),
  'utf8',
);

function docker(args, opts = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30000, ...opts }).trim();
}

function psql(sql) {
  return docker(
    ['exec', '-i', CONTAINER, 'psql', '-q', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-t', '-A'],
    { input: sql },
  );
}

function psqlAsync(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'docker',
      ['exec', '-i', CONTAINER, 'psql', '-q', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-t', '-A'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('psqlAsync timeout'));
    }, 30000);
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `psqlAsync exited ${code}`));
    });
    child.stdin.end(sql);
  });
}

function asServiceRole(sql) {
  return psql(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); ${sql} COMMIT;`).split(/\r?\n/).filter(Boolean).pop() ?? '';
}

function expectFail(sql, pattern, label) {
  let failed = false;
  let errMsg = '';
  try {
    psql(sql);
  } catch (err) {
    failed = true;
    errMsg = `${err.stderr || ''} ${err.message || ''}`;
  }
  assert.equal(failed, true, `Expected failure: ${label}`);
  if (pattern) assert.match(errMsg, pattern, `Unexpected error for ${label}: ${errMsg}`);
}

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const PM_SALES_1 = '22222222-2222-4222-8222-222222222221';
const PM_SALES_2 = '22222222-2222-4222-8222-222222222222';
const PB_SALES_1 = '33333333-3333-4333-8333-333333333331';

try {
  try { docker(['rm', '-f', CONTAINER]); } catch { /* ignore */ }
  console.log('Starting isolated disposable postgres:16-alpine container...');
  docker(['run', '-d', '--rm', '--name', CONTAINER, '-e', 'POSTGRES_PASSWORD=postgres', 'postgres:16-alpine']);

  // Wait for 2 consecutive SELECT 1 pings (avoids initdb restart race)
  let okCount = 0;
  for (let i = 0; i < 40; i++) {
    try {
      if (psql('SELECT 1;') === '1') {
        okCount++;
        if (okCount >= 2) break;
      }
    } catch {
      okCount = 0;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(okCount >= 2, 'Postgres did not become ready');

  // Bootstrap minimal Supabase auth/roles + existing leads/clients/profiles/assign_next_salesperson schema
  const baseMigrations = [
    'supabase/migrations/20261028054920_create_taha_phase_one_foundation.sql',
    'supabase/migrations/20261029095443_create_clients_table.sql',
    'supabase/migrations/20261030151500_role_based_access_and_lead_assignment.sql',
    'supabase/migrations/20261031190000_soft_delete_leads_and_lock_meta_source.sql',
    'supabase/migrations/20261204100000_sales_specialization_routing.sql',
    'supabase/migrations/20261210120000_separate_meta_form_responses.sql',
    'supabase/migrations/20261210163000_create_lead_notes.sql',
  ];

  psql(`
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text NOT NULL);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user);
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
  `);

  for (const rel of baseMigrations) {
    psql(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
  }
  // Apply our new migrations
  psql(migSql);
  psql(registryMigSql);
  psql(bothSpecMigSql);
  console.log('PASS 1: Applied website_lead_intake, create_website_integrations & add_both_salesperson_specialization migrations cleanly on PostgreSQL 16');

  // Seed disposable users
  psql(`
    INSERT INTO auth.users (id, email) VALUES
      ('${ADMIN_ID}', 'admin@local.test'),
      ('${PM_SALES_1}', 'pm1@local.test'),
      ('${PM_SALES_2}', 'pm2@local.test'),
      ('${PB_SALES_1}', 'pb1@local.test');
    UPDATE public.profiles SET role = 'admin', full_name = 'Admin', is_active = true WHERE id = '${ADMIN_ID}';
    UPDATE public.profiles SET role = 'sales', full_name = 'PM Sales 1', is_active = true, specialization = 'performance_marketing' WHERE id = '${PM_SALES_1}';
    UPDATE public.profiles SET role = 'sales', full_name = 'PM Sales 2', is_active = true, specialization = 'performance_marketing' WHERE id = '${PM_SALES_2}';
    UPDATE public.profiles SET role = 'sales', full_name = 'PB Sales 1', is_active = true, specialization = 'personal_branding' WHERE id = '${PB_SALES_1}';
  `);

  // TEST 2: Service-role Website lead creation + specialization round-robin + idempotency
  const pm1Assigned = asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`);
  const pm2Assigned = asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`);
  const pb1Assigned = asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`);
  assert.notEqual(pm1Assigned, pm2Assigned, 'PM pool must rotate across active PM salespeople');
  assert.equal(pb1Assigned, PB_SALES_1, 'PB pool must assign to PB salesperson');

  const webLeadId = asServiceRole(`
    INSERT INTO public.leads (name, phone, email, source, service, status, notes, meta_lead_id, meta_form_responses, idempotency_key, website_metadata, assigned_to, created_by)
    VALUES ('Aarav Web', '+91 9876543210', 'aarav@web.test', 'Website', 'Performance Marketing', 'new', '', NULL, NULL, 'web:taha-rap-lp:sub-1', '{"version":1,"site_key":"taha-rap-lp","campaign":"q4-rap","custom_fields":[]}'::jsonb, '${pm1Assigned}', '${ADMIN_ID}')
    RETURNING id;
  `);
  assert.ok(webLeadId, 'Website lead inserted');

  // Duplicate idempotency_key rejected with 23505
  expectFail(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    INSERT INTO public.leads (name, phone, source, service, status, notes, idempotency_key, assigned_to, created_by)
    VALUES ('Aarav Dup', '+91 9876543210', 'Website', 'Performance Marketing', 'new', '', 'web:taha-rap-lp:sub-1', '${pm2Assigned}', '${ADMIN_ID}');
    COMMIT;
  `, /duplicate key value violates unique constraint "leads_idempotency_key_idx"/, 'Duplicate idempotency_key blocked');
  console.log('PASS 2: Website lead insertion, specialization routing, and idempotency uniqueness verified');

  // TEST 3: Website lead converts cleanly to Website client (clients.source CHECK allows Website)
  const clientId = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    INSERT INTO public.clients (name, phone, email, service, source, assigned_to, status, lead_id, created_by)
    VALUES ('Aarav Web', '+91 9876543210', 'aarav@web.test', 'Performance Marketing', 'Website', '${pm1Assigned}', 'active', '${webLeadId}', '${ADMIN_ID}')
    RETURNING id;
    COMMIT;
  `).split(/\r?\n/).filter(Boolean).pop();
  assert.ok(clientId, 'Website lead converted cleanly into Website client');
  console.log('PASS 3: Website lead-to-client conversion verified');

  // TEST 4: Authenticated users (even Admin) cannot forge/modify website_metadata or idempotency_key
  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    INSERT INTO public.leads (name, phone, source, service, status, notes, website_metadata, assigned_to, created_by)
    VALUES ('Forged', '9876500000', 'Website', 'PM', 'new', '', '{"site_key":"fake"}'::jsonb, '${pm1Assigned}', '${ADMIN_ID}');
    COMMIT;
  `, /Website attribution metadata can only be written/, 'Authenticated INSERT cannot forge website_metadata');

  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    UPDATE public.leads SET website_metadata = '{"site_key":"tampered"}'::jsonb WHERE id = '${webLeadId}';
    COMMIT;
  `, /Website attribution metadata is read-only/, 'Authenticated UPDATE cannot modify website_metadata');

  // Normal lead status update by admin still succeeds
  const updatedStatus = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    UPDATE public.leads SET status = 'contacted' WHERE id = '${webLeadId}' RETURNING status;
    COMMIT;
  `).split(/\r?\n/).filter(Boolean).pop();
  assert.equal(updatedStatus, 'contacted');

  // Existing Meta lead source lock & meta_form_responses immutability still intact
  const metaLeadId = asServiceRole(`
    INSERT INTO public.leads (name, phone, source, service, status, notes, meta_lead_id, meta_form_responses, assigned_to, created_by)
    VALUES ('Meta Lead', '9876511111', 'Meta Ads', 'PM', 'new', '', 'meta-12345', '{"version":1,"responses":[]}'::jsonb, '${pm1Assigned}', '${ADMIN_ID}')
    RETURNING id;
  `);
  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    UPDATE public.leads SET source = 'Website' WHERE id = '${metaLeadId}';
    COMMIT;
  `, /Cannot modify the source of a Meta-origin lead/, 'Meta lead source remains locked');
  console.log('PASS 4: website_metadata immutability and Meta lead regression guards verified');

  // TEST 5: Durable rate limiting & strict service_role-only RLS/grants
  const rl1 = asServiceRole(`SELECT public.check_website_lead_rate_limit('ip:testbucket', 60, 2);`);
  const rl2 = asServiceRole(`SELECT public.check_website_lead_rate_limit('ip:testbucket', 60, 2);`);
  const rl3 = asServiceRole(`SELECT public.check_website_lead_rate_limit('ip:testbucket', 60, 2);`);
  assert.equal(rl1, 't');
  assert.equal(rl2, 't');
  assert.equal(rl3, 'f', '3rd request within 60s window (max 2) must be rate-limited');

  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT * FROM public.website_lead_rate_limits;
    COMMIT;
  `, /permission denied/, 'Authenticated users cannot access website_lead_rate_limits');

  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT public.check_website_lead_rate_limit('ip:hack', 60, 100);
    COMMIT;
  `, /permission denied/, 'Authenticated users cannot call check_website_lead_rate_limit');
  console.log('PASS 5: Durable rate limiting and service_role-only RLS/grants verified');

  // TEST 6: Two SIMULTANEOUS concurrent requests with the same idempotency_key + phone bucket
  // create exactly 1 lead, advance round-robin exactly ONCE, and consume ONLY 1 phone quota entry
  psql(`UPDATE public.profiles SET last_assigned_at = NULL, last_pm_assigned_at = NULL, last_pb_assigned_at = NULL WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}');`);
  const concurrentPhoneBucket = 'phone:concurrent-atomic-test';
  const concurrentSql = `
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    SELECT created, duplicate, rate_limited FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:concurrent-key-1',
      'Concurrent Visitor',
      '+91 9876543219',
      'concurrent@web.test',
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","campaign":"burst","custom_fields":[]}'::jsonb,
      'Concurrent test note',
      '${concurrentPhoneBucket}',
      3600,
      3
    );
    COMMIT;
  `;
  const [cRes1, cRes2] = await Promise.all([psqlAsync(concurrentSql), psqlAsync(concurrentSql)]);
  const outcomes = [cRes1.split(/\r?\n/).filter(Boolean).pop(), cRes2.split(/\r?\n/).filter(Boolean).pop()].sort();
  assert.deepEqual(outcomes, ['f|t|f', 't|f|f'], `Expected one created (t|f|f) and one duplicate (f|t|f), got: ${outcomes.join(', ')}`);

  const leadCountForKey = psql(`SELECT count(*) FROM public.leads WHERE idempotency_key = 'web:taha-rap-lp:concurrent-key-1';`);
  assert.equal(leadCountForKey, '1', 'Simultaneous duplicate requests must create exactly 1 lead');

  const assignedCount = psql(`SELECT count(*) FROM public.profiles WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}') AND last_assigned_at IS NOT NULL;`);
  assert.equal(assignedCount, '1', 'Simultaneous duplicate requests must advance round-robin exactly ONCE');

  const concurrentPhoneRows = psql(`SELECT count(*) FROM public.website_lead_rate_limits WHERE bucket_key = '${concurrentPhoneBucket}';`);
  assert.equal(concurrentPhoneRows, '1', 'Simultaneous identical submissions must consume ONLY 1 phone quota entry (not 2)');

  const firstAssigned = psql(`SELECT assigned_to FROM public.leads WHERE idempotency_key = 'web:taha-rap-lp:concurrent-key-1';`);
  const otherPm = firstAssigned === PM_SALES_1 ? PM_SALES_2 : PM_SALES_1;

  // TEST 7: Failed lead creation rolls back BOTH round-robin advancement AND phone quota entry
  const beforeTimestamps = psql(`SELECT id || '=' || COALESCE(last_assigned_at::text, 'NULL') FROM public.profiles WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}') ORDER BY id;`);
  expectFail(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    SELECT * FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:failing-insert-key',
      NULL,
      '+91 9876543220',
      NULL,
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","custom_fields":[]}'::jsonb,
      NULL,
      '${concurrentPhoneBucket}',
      3600,
      3
    );
    COMMIT;
  `, /null value in column "name"/, 'Failed lead insert must raise error and roll back');
  const afterTimestamps = psql(`SELECT id || '=' || COALESCE(last_assigned_at::text, 'NULL') FROM public.profiles WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}') ORDER BY id;`);
  assert.equal(afterTimestamps, beforeTimestamps, 'Failed lead insert must NOT consume a round-robin slot');
  assert.equal(
    psql(`SELECT count(*) FROM public.website_lead_rate_limits WHERE bucket_key = '${concurrentPhoneBucket}';`),
    '1',
    'Failed lead insert must roll back its phone quota entry too',
  );

  // Genuine separate enquiry #2 (new idempotency_key, same phone bucket) succeeds (quota 2 of 3) & rotates to other PM
  const nextRes2 = asServiceRole(`
    SELECT created || '|' || duplicate || '|' || rate_limited FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:genuine-key-2',
      'Genuine Second Visitor',
      '+91 9876543219',
      NULL,
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","custom_fields":[]}'::jsonb,
      NULL,
      '${concurrentPhoneBucket}',
      3600,
      3
    );
  `);
  assert.equal(nextRes2, 'true|false|false');
  assert.equal(psql(`SELECT assigned_to FROM public.leads WHERE idempotency_key = 'web:taha-rap-lp:genuine-key-2';`), otherPm);

  // Genuine separate enquiry #3 succeeds (quota 3 of 3)
  const nextRes3 = asServiceRole(`
    SELECT created || '|' || duplicate || '|' || rate_limited FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:genuine-key-3',
      'Genuine Third Visitor',
      '+91 9876543219',
      NULL,
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","custom_fields":[]}'::jsonb,
      NULL,
      '${concurrentPhoneBucket}',
      3600,
      3
    );
  `);
  assert.equal(nextRes3, 'true|false|false');
  assert.equal(psql(`SELECT count(*) FROM public.website_lead_rate_limits WHERE bucket_key = '${concurrentPhoneBucket}';`), '3');

  // Even AFTER phone quota is full (3/3), retrying an already-accepted idempotency_key STILL returns duplicate (NOT rate_limited!)
  const retryAfterFull = asServiceRole(`
    SELECT created || '|' || duplicate || '|' || rate_limited FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:concurrent-key-1',
      'Concurrent Visitor',
      '+91 9876543219',
      NULL,
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","custom_fields":[]}'::jsonb,
      NULL,
      '${concurrentPhoneBucket}',
      3600,
      3
    );
  `);
  assert.equal(retryAfterFull, 'false|true|false', 'Retry of accepted key must return duplicate even when phone quota is full');

  // Genuine NEW submission #4 (different idempotency_key) IS rate-limited (429) without advancing routing
  const beforeRlTimestamps = psql(`SELECT id || '=' || COALESCE(last_assigned_at::text, 'NULL') FROM public.profiles WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}') ORDER BY id;`);
  const nextRes4 = asServiceRole(`
    SELECT created || '|' || duplicate || '|' || rate_limited FROM public.create_website_lead_atomic(
      'web:taha-rap-lp:genuine-key-4-blocked',
      'Genuine Fourth Visitor',
      '+91 9876543219',
      NULL,
      'Performance Marketing',
      'performance_marketing',
      '{"version":1,"site_key":"taha-rap-lp","custom_fields":[]}'::jsonb,
      NULL,
      '${concurrentPhoneBucket}',
      3600,
      3
    );
  `);
  assert.equal(nextRes4, 'false|false|true', '4th genuine new submission within 1h must be rate-limited');
  const afterRlTimestamps = psql(`SELECT id || '=' || COALESCE(last_assigned_at::text, 'NULL') FROM public.profiles WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}') ORDER BY id;`);
  assert.equal(afterRlTimestamps, beforeRlTimestamps, 'Rate-limited submission must NOT advance round-robin');

  // Authenticated role must be blocked from calling create_website_lead_atomic
  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT * FROM public.create_website_lead_atomic('k', 'N', '9876543210', NULL, 'PM', NULL, '{}'::jsonb, NULL, 'phone:x', 3600, 3);
    COMMIT;
  `, /permission denied/, 'Authenticated users cannot call create_website_lead_atomic');
  console.log('PASS 6: Concurrent idempotency atomicity (1 lead, 1 phone quota, 1 routing advance) & failed-insert rollback verified');
  console.log('PASS 7: Retries succeed even at full phone quota while 4th new submission returns rate_limited without touching routing');

  // TEST 8: Website Integrations Registry (RLS, admin-only SELECT, server-only writes, duplicate guards, immutable site_key, deactivation)
  const pmSiteId = asServiceRole(`
    INSERT INTO public.website_integrations (name, site_key, primary_origin, allowed_origins, default_specialization, description, is_active, created_by, updated_by)
    VALUES ('RAP Main LP', 'site_aaaa1111bbbb2222cccc', 'https://rap.tahamedia.in', ARRAY['https://rap.tahamedia.in', 'https://taha-rap.vercel.app'], 'performance_marketing', 'RAP landing', true, '${ADMIN_ID}', '${ADMIN_ID}')
    RETURNING id;
  `);
  assert.ok(pmSiteId, 'service_role can register a website integration');

  // Admin can SELECT registered websites
  const adminVisibleCount = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SELECT count(*) FROM public.website_integrations;
    COMMIT;
  `).split(/\r?\n/).filter(Boolean).pop();
  assert.equal(adminVisibleCount, '1', 'Admin can read website_integrations');

  // Non-admin salesperson sees 0 rows
  const salesVisibleCount = psql(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${PM_SALES_1}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    SELECT count(*) FROM public.website_integrations;
    COMMIT;
  `).split(/\r?\n/).filter(Boolean).pop();
  assert.equal(salesVisibleCount, '0', 'Salesperson must NOT see website_integrations');

  // Direct browser writes blocked even for Admin
  expectFail(`
    BEGIN;
    SET LOCAL ROLE authenticated;
    SELECT set_config('request.jwt.claim.sub', '${ADMIN_ID}', true);
    SELECT set_config('request.jwt.claim.role', 'authenticated', true);
    INSERT INTO public.website_integrations (name, site_key, primary_origin, allowed_origins, default_specialization, created_by)
    VALUES ('Direct Browser Write', 'site_99998888777766665555', 'https://evil.test', ARRAY['https://evil.test'], 'performance_marketing', '${ADMIN_ID}');
    COMMIT;
  `, /permission denied/, 'Direct browser INSERT into website_integrations blocked');

  // Duplicate website name rejected (23505)
  expectFail(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    INSERT INTO public.website_integrations (name, site_key, primary_origin, allowed_origins, default_specialization, created_by)
    VALUES ('rap main lp', 'site_dddd1111eeee2222ffff', 'https://other.tahamedia.in', ARRAY['https://other.tahamedia.in'], 'personal_branding', '${ADMIN_ID}');
    COMMIT;
  `, /duplicate key value violates unique constraint "website_integrations_name_lower_idx"/, 'Duplicate website name rejected');

  // Duplicate (primary_origin, default_specialization) rejected (23505)
  expectFail(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    INSERT INTO public.website_integrations (name, site_key, primary_origin, allowed_origins, default_specialization, created_by)
    VALUES ('RAP Duplicate Origin', 'site_dddd1111eeee22220000', 'https://rap.tahamedia.in', ARRAY['https://rap.tahamedia.in'], 'performance_marketing', '${ADMIN_ID}');
    COMMIT;
  `, /duplicate key value violates unique constraint "website_integrations_origin_spec_idx"/, 'Duplicate origin+specialization rejected');

  // site_key is immutable on UPDATE
  expectFail(`
    BEGIN;
    SET LOCAL ROLE service_role;
    SELECT set_config('request.jwt.claim.role', 'service_role', true);
    UPDATE public.website_integrations SET site_key = 'site_mutated000011112222' WHERE id = '${pmSiteId}';
    COMMIT;
  `, /Website site_key is immutable/, 'Mutating site_key blocked by guard trigger');

  // Deactivating website immediately updates is_active to false
  const toggled = asServiceRole(`UPDATE public.website_integrations SET is_active = false, updated_by = '${ADMIN_ID}' WHERE id = '${pmSiteId}' RETURNING is_active;`);
  assert.equal(toggled, 'f', 'Deactivation immediately marks website inactive');
  console.log('PASS 8: Website integrations registry RLS, server-only writes, duplicate guards, immutable site_key & deactivation verified');

  // TEST 9: Dynamic PM / PB / BOTH salesperson pools & independent round-robin queues on real PG16
  const KUMAR_ID = '44444444-4444-4444-8444-444444444401';
  const RAVI_ID = '44444444-4444-4444-8444-444444444402';
  const ARUN_ID = '44444444-4444-4444-8444-444444444403';
  const PRIYA_ID = '44444444-4444-4444-8444-444444444404';
  const EDITOR_ID = '44444444-4444-4444-8444-444444444405';

  // Deactivate previous seed reps so only the 4-rep test roster participates
  psql(`
    UPDATE public.profiles SET is_active = false WHERE id IN ('${PM_SALES_1}', '${PM_SALES_2}', '${PB_SALES_1}');
    INSERT INTO auth.users (id, email) VALUES
      ('${KUMAR_ID}', 'kumar@local.test'),
      ('${RAVI_ID}', 'ravi@local.test'),
      ('${ARUN_ID}', 'arun@local.test'),
      ('${PRIYA_ID}', 'priya@local.test'),
      ('${EDITOR_ID}', 'editor@local.test');
    UPDATE public.profiles SET role = 'sales', full_name = 'Kumar', is_active = true, specialization = 'both', created_at = '2026-11-01T01:00:00Z' WHERE id = '${KUMAR_ID}';
    UPDATE public.profiles SET role = 'sales', full_name = 'Ravi', is_active = true, specialization = 'performance_marketing', created_at = '2026-11-01T02:00:00Z' WHERE id = '${RAVI_ID}';
    UPDATE public.profiles SET role = 'sales', full_name = 'Arun', is_active = true, specialization = 'both', created_at = '2026-11-01T03:00:00Z' WHERE id = '${ARUN_ID}';
    UPDATE public.profiles SET role = 'sales', full_name = 'Priya', is_active = true, specialization = 'personal_branding', created_at = '2026-11-01T04:00:00Z' WHERE id = '${PRIYA_ID}';
    UPDATE public.profiles SET role = 'editor', full_name = 'Editor', is_active = true, specialization = NULL WHERE id = '${EDITOR_ID}';
  `);

  // Constraints: non-sales cannot use 'both'; website_integrations rejects 'both'; assign_next_salesperson('both') rejected
  expectFail(
    `UPDATE public.profiles SET specialization = 'both' WHERE id = '${EDITOR_ID}';`,
    /profiles_sales_only_specialization_check/,
    'Non-sales profile cannot hold both specialization',
  );
  expectFail(
    `BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); INSERT INTO public.website_integrations (name, site_key, primary_origin, allowed_origins, default_specialization, created_by) VALUES ('Bad Both Site', 'site_both111122223333', 'https://both.tahamedia.in', ARRAY['https://both.tahamedia.in'], 'both', '${ADMIN_ID}'); COMMIT;`,
    /website_integrations_default_specialization_check/,
    'website_integrations rejects both as source specialization',
  );
  expectFail(
    `BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); SELECT public.assign_next_salesperson('both'); COMMIT;`,
    /Invalid salesperson specialization: both/,
    'assign_next_salesperson rejects both as target pool',
  );
  expectFail(
    `BEGIN; SET LOCAL ROLE authenticated; SELECT public.assign_next_salesperson('performance_marketing'); COMMIT;`,
    /permission denied/,
    'authenticated cannot execute assign_next_salesperson(text)',
  );

  // Independent PM sequence (6 leads via create_website_lead_atomic)
  const pmSeqPg = [];
  for (let i = 1; i <= 6; i++) {
    asServiceRole(`SELECT * FROM public.create_website_lead_atomic('web:both-test:pm-${i}', 'PM Visitor ${i}', '+91980010000${i}', NULL, 'Performance Marketing', 'performance_marketing', '{"version":1,"site_key":"both-test","custom_fields":[]}'::jsonb, NULL, NULL, 3600, 100);`);
    pmSeqPg.push(psql(`SELECT assigned_to FROM public.leads WHERE idempotency_key = 'web:both-test:pm-${i}';`));
  }
  assert.deepEqual(pmSeqPg, [KUMAR_ID, RAVI_ID, ARUN_ID, KUMAR_ID, RAVI_ID, ARUN_ID], 'PG16 PM sequence must be Kumar -> Ravi -> Arun -> repeat');

  // Verify PM traffic left last_pb_assigned_at completely NULL for Kumar and Arun
  const pbTsBefore = psql(`SELECT count(*) FROM public.profiles WHERE id IN ('${KUMAR_ID}', '${ARUN_ID}') AND last_pb_assigned_at IS NOT NULL;`);
  assert.equal(pbTsBefore, '0', 'PM assignments must NOT touch last_pb_assigned_at');

  // Independent PB sequence (6 leads via create_website_lead_atomic)
  const pbSeqPg = [];
  for (let i = 1; i <= 6; i++) {
    asServiceRole(`SELECT * FROM public.create_website_lead_atomic('web:both-test:pb-${i}', 'PB Visitor ${i}', '+91980020000${i}', NULL, 'Personal Branding', 'personal_branding', '{"version":1,"site_key":"both-test","custom_fields":[]}'::jsonb, NULL, NULL, 3600, 100);`);
    pbSeqPg.push(psql(`SELECT assigned_to FROM public.leads WHERE idempotency_key = 'web:both-test:pb-${i}';`));
  }
  assert.deepEqual(pbSeqPg, [KUMAR_ID, ARUN_ID, PRIYA_ID, KUMAR_ID, ARUN_ID, PRIYA_ID], 'PG16 PB sequence must be Kumar -> Arun -> Priya -> repeat');

  // Concurrent PM + PB assignments with 'both' reps
  const [cpm1, cpm2, cpb1, cpb2] = await Promise.all([
    psqlAsync(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); SELECT public.assign_next_salesperson('performance_marketing'); COMMIT;`),
    psqlAsync(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); SELECT public.assign_next_salesperson('performance_marketing'); COMMIT;`),
    psqlAsync(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); SELECT public.assign_next_salesperson('personal_branding'); COMMIT;`),
    psqlAsync(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.role', 'service_role', true); SELECT public.assign_next_salesperson('personal_branding'); COMMIT;`),
  ]);
  const lastRow = (s) => s.split(/\r?\n/).filter(Boolean).pop();
  assert.equal(new Set([lastRow(cpm1), lastRow(cpm2)]).size, 2, 'Concurrent PM calls must assign distinct reps');
  assert.equal(new Set([lastRow(cpb1), lastRow(cpb2)]).size, 2, 'Concurrent PB calls must assign distinct reps');

  // Snapshot existing lead ownership & verify specialization changes NEVER alter existing leads
  const ownershipBefore = psql(`SELECT id || '=' || COALESCE(assigned_to::text, 'NULL') || '|' || notes FROM public.leads ORDER BY id;`);
  const notesBefore = psql(`SELECT id || '=' || content FROM public.lead_notes ORDER BY id;`);

  // Deactivate Arun ('both') -> excluded from both PM and PB
  psql(`UPDATE public.profiles SET is_active = false WHERE id = '${ARUN_ID}';`);
  const pmNoArun = [
    asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`),
    asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`),
  ];
  const pbNoArun = [
    asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`),
    asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`),
  ];
  assert.ok(!pmNoArun.includes(ARUN_ID) && !pbNoArun.includes(ARUN_ID), 'Inactive both rep excluded from both pools');

  // Both -> PM (Kumar leaves PB immediately)
  psql(`UPDATE public.profiles SET specialization = 'performance_marketing' WHERE id = '${KUMAR_ID}';`);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`), PRIYA_ID);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`), PRIYA_ID);

  // Both -> PB (move Kumar to PB, leaves PM immediately)
  psql(`UPDATE public.profiles SET specialization = 'personal_branding' WHERE id = '${KUMAR_ID}';`);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`), RAVI_ID);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`), RAVI_ID);

  // PM -> Both (Ravi joins PB immediately)
  psql(`UPDATE public.profiles SET specialization = 'both' WHERE id = '${RAVI_ID}';`);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('personal_branding');`), RAVI_ID);

  // PB -> PM (Priya joins PM immediately)
  psql(`UPDATE public.profiles SET specialization = 'performance_marketing' WHERE id = '${PRIYA_ID}';`);
  assert.equal(asServiceRole(`SELECT public.assign_next_salesperson('performance_marketing');`), PRIYA_ID);

  // Legacy unmapped Meta form routing (NULL) still rotates across all active sales reps via last_assigned_at
  const legacyBatch = [
    asServiceRole(`SELECT public.assign_next_salesperson(NULL);`),
    asServiceRole(`SELECT public.assign_next_salesperson(NULL);`),
    asServiceRole(`SELECT public.assign_next_salesperson(NULL);`),
  ];
  assert.equal(new Set(legacyBatch).size, 3, 'Legacy NULL pool must rotate across all 3 active sales reps');

  // Existing leads and notes MUST be byte-for-byte unchanged
  assert.equal(psql(`SELECT id || '=' || COALESCE(assigned_to::text, 'NULL') || '|' || notes FROM public.leads ORDER BY id;`), ownershipBefore, 'Existing lead ownership & notes must remain unchanged');
  assert.equal(psql(`SELECT id || '=' || content FROM public.lead_notes ORDER BY id;`), notesBefore, 'Existing lead_notes must remain unchanged');
  console.log('PASS 9: Dynamic PM / PB / BOTH pools, independent sequences, transitions, concurrency & ownership protection verified on PG16');

  console.log('\nALL ISOLATED POSTGRESQL 16 WEBSITE LEAD & SPECIALIZATION POOL TESTS PASSED (9/9).\n');
} finally {
  try { docker(['rm', '-f', CONTAINER]); } catch { /* ignore */ }
}
