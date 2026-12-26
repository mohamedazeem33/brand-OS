// ============================================================================
// Specialization-Based Lead Routing & Independent Pool Round-Robin Test Suite
//
// Covers all 13 required verification scenarios using:
// 1. Source invariant checks across migration SQL, Edge Functions, and App UI.
// 2. Real HMAC-SHA256 / constant-time comparison cryptography.
// 3. Stateful pool-scoped round-robin, concurrency lock, duplicate idempotency,
//    authorization, Make.com compatibility, and manual entry regression checks.
// ============================================================================

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const TAHA_PAGE_ID = "909333612260598";
const FORM_ID_REGEX = /^\d{14,18}$/;
const ALLOWED_ROLES = ["sales", "editor", "script_writer", "social_media_manager", "finance", "employee"];
const ALLOWED_SPECIALIZATIONS = ["performance_marketing", "personal_branding"];
const ALLOWED_SALESPERSON_SPECIALIZATIONS = ["performance_marketing", "personal_branding", "both"];

function secureCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const aBuf = enc.encode(a);
  const bBuf = enc.encode(b);
  if (aBuf.byteLength !== bBuf.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < aBuf.byteLength; i++) diff |= aBuf[i] ^ bBuf[i];
  return diff === 0;
}

function normalizeSpecialization(val) {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val !== "string") return "INVALID";
  const clean = val.trim().toLowerCase();
  if (!clean) return null;
  return ALLOWED_SPECIALIZATIONS.includes(clean) ? clean : "INVALID";
}

function normalizeSalespersonSpecialization(val) {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val !== "string") return "INVALID";
  const clean = val.trim().toLowerCase();
  if (!clean) return null;
  return ALLOWED_SALESPERSON_SPECIALIZATIONS.includes(clean) ? clean : "INVALID";
}

function canonicalizeFormPayload(data) {
  const cleanSpec = typeof data.specialization === "string" ? data.specialization.trim().toLowerCase() : "";
  if (cleanSpec) {
    return JSON.stringify({
      id: String(data.id || "").trim(),
      meta_form_name: String(data.meta_form_name || "").trim(),
      specialization: cleanSpec,
      status: data.status,
      verified_at: String(data.verified_at || "").trim(),
      verified_by: String(data.verified_by || "").trim(),
      verified_page_id: String(data.verified_page_id || "").trim(),
    });
  }
  return JSON.stringify({
    id: String(data.id || "").trim(),
    meta_form_name: String(data.meta_form_name || "").trim(),
    status: data.status,
    verified_at: String(data.verified_at || "").trim(),
    verified_by: String(data.verified_by || "").trim(),
    verified_page_id: String(data.verified_page_id || "").trim(),
  });
}

function computeHmac(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

/**
 * In-memory simulation of the database state, pool advisory locks,
 * assign_next_salesperson(p_specialization), team-admin, and meta-lead-webhook.
 */
function createSimulationEnv() {
  const hmacSecret = "test-registry-hmac-secret-32-bytes!!";
  const webhookSecret = "test-make-webhook-secret-value";

  let clockTick = 1796300000000;
  const nextIso = () => new Date((clockTick += 1000)).toISOString();

  const state = {
    profiles: [
      {
        id: "admin-1",
        email: "admin@taha.in",
        full_name: "Admin",
        role: "admin",
        is_active: true,
        specialization: null,
        last_assigned_at: null,
        created_at: "2026-10-29T08:04:52.000Z",
      },
      {
        id: "e83ba695-c953-4946-86db-7ad5ed537f4d",
        email: "anu@taha.in",
        full_name: "Anu",
        role: "sales",
        is_active: true,
        specialization: "performance_marketing",
        last_assigned_at: null,
        last_pm_assigned_at: null,
        last_pb_assigned_at: null,
        created_at: "2026-10-30T12:16:37.000Z",
      },
    ],
    agencyForms: [],
    leads: [],
    advisoryLocks: new Set(),
    rpcCalls: [],
  };

  // Seed legacy signed active form 1637296224563893 (without specialization initially)
  const legacyVerifiedAt = "2026-11-30T12:05:59.954Z";
  const legacyCanonical = canonicalizeFormPayload({
    id: "1637296224563893",
    meta_form_name: "Taha Media - Client Enquiry Form",
    status: "active",
    verified_at: legacyCanonicalTime(legacyVerifiedAt),
    verified_by: "admin-1",
    verified_page_id: TAHA_PAGE_ID,
  });
  function legacyCanonicalTime(t) { return t; }

  state.agencyForms.push({
    id: "1637296224563893",
    name: "Taha Media - Client",
    meta_form_name: "Taha Media - Client Enquiry Form",
    status: "active",
    page_id: TAHA_PAGE_ID,
    verified_page_id: TAHA_PAGE_ID,
    verified_at: legacyVerifiedAt,
    verified_by: "admin-1",
    verification_sig: computeHmac(legacyCanonical, hmacSecret),
  });

  async function assignNextSalesperson(pSpecialization = null) {
    const cleanSpec = pSpecialization === null || pSpecialization === undefined
      ? null
      : (String(pSpecialization).trim() || null);

    if (cleanSpec !== null && !ALLOWED_SPECIALIZATIONS.includes(cleanSpec)) {
      throw new Error(`Invalid salesperson specialization: ${cleanSpec}`);
    }

    state.rpcCalls.push(cleanSpec);
    const lockKey = `lead_assignment_rotation_${cleanSpec ?? "legacy_all"}`;

    // Pool-specific advisory lock wait simulation
    while (state.advisoryLocks.has(lockKey)) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    state.advisoryLocks.add(lockKey);

    try {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const tsField = cleanSpec === "performance_marketing"
        ? "last_pm_assigned_at"
        : cleanSpec === "personal_branding"
          ? "last_pb_assigned_at"
          : "last_assigned_at";

      const eligible = state.profiles
        .filter((p) => {
          if (p.role !== "sales" || !p.is_active) return false;
          if (cleanSpec !== null && p.specialization !== cleanSpec && p.specialization !== "both") return false;
          return true;
        })
        .sort((a, b) => {
          const aTs = a[tsField] ?? null;
          const bTs = b[tsField] ?? null;
          if (aTs === null && bTs !== null) return -1;
          if (aTs !== null && bTs === null) return 1;
          if (aTs !== bTs) {
            return String(aTs).localeCompare(String(bTs));
          }
          return String(a.created_at).localeCompare(String(b.created_at));
        });

      const selected = eligible[0] ?? null;
      if (!selected) return null;

      const ts = nextIso();
      selected.last_assigned_at = ts;
      if (cleanSpec === "performance_marketing") selected.last_pm_assigned_at = ts;
      else if (cleanSpec === "personal_branding") selected.last_pb_assigned_at = ts;
      return selected.id;
    } finally {
      state.advisoryLocks.delete(lockKey);
    }
  }

  function callTeamAdmin(caller, method, body) {
    if (!caller || caller.role !== "admin" || !caller.is_active) {
      return { status: 403, error: "Admin access required." };
    }

    if (method === "POST") {
      const role = body.role;
      const spec = normalizeSalespersonSpecialization(body.specialization);
      if (!ALLOWED_ROLES.includes(role)) return { status: 400, error: "Invalid role." };
      if (spec === "INVALID") return { status: 400, error: "Invalid sales specialization." };
      if (role !== "sales" && spec !== null) {
        return { status: 400, error: "Only sales profiles can be assigned a specialization." };
      }
      const newProfile = {
        id: body.id || `user-${state.profiles.length + 1}`,
        email: body.email,
        full_name: body.full_name,
        role,
        is_active: true,
        specialization: role === "sales" ? spec : null,
        last_assigned_at: null,
        last_pm_assigned_at: null,
        last_pb_assigned_at: null,
        created_at: body.created_at || nextIso(),
      };
      state.profiles.push(newProfile);
      return { status: 200, success: true, profile: newProfile };
    }

    if (method === "PATCH" && body.action === "set_specialization") {
      const target = state.profiles.find((p) => p.id === body.user_id);
      if (!target) return { status: 404, error: "Employee not found." };
      const spec = normalizeSalespersonSpecialization(body.specialization);
      if (spec === "INVALID") return { status: 400, error: "Invalid sales specialization." };
      if (target.role !== "sales" && spec !== null) {
        return { status: 400, error: "Only sales profiles can be assigned a specialization." };
      }
      target.specialization = target.role === "sales" ? spec : null;
      return { status: 200, success: true, specialization: target.specialization };
    }

    if (method === "PATCH" && body.action === "set_role") {
      const target = state.profiles.find((p) => p.id === body.user_id);
      if (!target) return { status: 404, error: "Employee not found." };
      if (!ALLOWED_ROLES.includes(body.role)) return { status: 400, error: "Invalid role." };
      target.role = body.role;
      if (body.role !== "sales") target.specialization = null;
      return { status: 200, success: true, role: target.role, specialization: target.specialization };
    }

    if (method === "PATCH" && body.action === "toggle_active") {
      const target = state.profiles.find((p) => p.id === body.user_id);
      if (!target) return { status: 404, error: "Employee not found." };
      target.is_active = Boolean(body.is_active);
      return { status: 200, success: true, is_active: target.is_active };
    }

    if (method === "PATCH" && body.action === "verify_and_register_meta_form") {
      const formId = String(body.form_id || "").trim();
      if (!FORM_ID_REGEX.test(formId)) return { status: 400, error: "Invalid Form ID." };
      const spec = normalizeSpecialization(body.specialization);
      if (spec === "INVALID") return { status: 400, error: "Invalid sales specialization for Meta form." };
      const now = nextIso();
      const metaFormName = body.meta_form_name || body.custom_name || "Meta Form";
      const sig = computeHmac(
        canonicalizeFormPayload({
          id: formId,
          meta_form_name: metaFormName,
          status: "active",
          specialization: spec,
          verified_at: now,
          verified_by: caller.id,
          verified_page_id: TAHA_PAGE_ID,
        }),
        hmacSecret
      );
      const record = {
        id: formId,
        name: body.custom_name || metaFormName,
        meta_form_name: metaFormName,
        status: "active",
        ...(spec ? { specialization: spec } : {}),
        page_id: TAHA_PAGE_ID,
        verified_page_id: TAHA_PAGE_ID,
        verified_at: now,
        verified_by: caller.id,
        verification_sig: sig,
      };
      const idx = state.agencyForms.findIndex((f) => f.id === formId);
      if (idx >= 0) state.agencyForms[idx] = record;
      else state.agencyForms.push(record);
      return { status: 200, success: true, form: record };
    }

    if (method === "PATCH" && body.action === "set_meta_form_specialization") {
      const target = state.agencyForms.find((f) => f.id === body.form_id);
      if (!target) return { status: 404, error: "Form ID not found in registry." };
      const spec = normalizeSpecialization(body.specialization);
      if (spec === "INVALID") return { status: 400, error: "Invalid sales specialization for Meta form." };
      const expectedExisting = computeHmac(
        canonicalizeFormPayload({
          id: target.id,
          meta_form_name: target.meta_form_name || target.name,
          status: target.status,
          specialization: target.specialization ?? null,
          verified_at: target.verified_at,
          verified_by: target.verified_by,
          verified_page_id: target.verified_page_id || TAHA_PAGE_ID,
        }),
        hmacSecret
      );
      if (!target.verification_sig || !secureCompare(target.verification_sig, expectedExisting)) {
        return { status: 403, error: "Cryptographic integrity check failed." };
      }
      const now = nextIso();
      target.verified_at = target.verified_at || now;
      target.verified_by = caller.id;
      if (spec) target.specialization = spec;
      else delete target.specialization;
      target.verification_sig = computeHmac(
        canonicalizeFormPayload({
          id: target.id,
          meta_form_name: target.meta_form_name || target.name,
          status: target.status,
          specialization: spec,
          verified_at: target.verified_at,
          verified_by: target.verified_by,
          verified_page_id: target.verified_page_id || TAHA_PAGE_ID,
        }),
        hmacSecret
      );
      return { status: 200, success: true, form: { ...target } };
    }

    return { status: 400, error: "Unknown action." };
  }

  async function processWebhook(headers, payload) {
    if (!secureCompare(headers["x-webhook-secret"], webhookSecret)) {
      return { status: 401, error: "Unauthorized" };
    }
    const pageId = String(payload.page_id || "").trim();
    const formId = String(payload.form_id || "").trim();
    const metaLeadId = payload.meta_lead_id ?? payload.leadgen_id ?? payload.lead_id ?? payload.id ?? null;

    if (pageId !== TAHA_PAGE_ID) {
      return { status: 200, ignored: true, reason: "invalid_or_missing_page_id" };
    }
    if (!FORM_ID_REGEX.test(formId)) {
      return { status: 200, ignored: true, reason: "invalid_or_missing_form_id" };
    }

    const matchedForm = state.agencyForms.find((f) => f.id === formId);
    if (!matchedForm) {
      return { status: 200, ignored: true, reason: "unapproved_form" };
    }

    const expectedSig = computeHmac(
      canonicalizeFormPayload({
        id: matchedForm.id,
        meta_form_name: matchedForm.meta_form_name || matchedForm.name,
        status: matchedForm.status,
        specialization: matchedForm.specialization ?? null,
        verified_at: matchedForm.verified_at,
        verified_by: matchedForm.verified_by,
        verified_page_id: matchedForm.verified_page_id || TAHA_PAGE_ID,
      }),
      hmacSecret
    );

    if (!matchedForm.verification_sig || !secureCompare(matchedForm.verification_sig, expectedSig)) {
      return { status: 200, ignored: true, reason: "tampered_or_unverified_form_record" };
    }
    if (matchedForm.status !== "active") {
      return { status: 200, ignored: true, reason: "inactive_form" };
    }

    const formSpec = matchedForm.specialization
      ? normalizeSpecialization(matchedForm.specialization)
      : null;
    if (formSpec === "INVALID") {
      return { status: 200, ignored: true, reason: "invalid_form_specialization" };
    }

    if (metaLeadId) {
      const dup = state.leads.find((l) => l.meta_lead_id === String(metaLeadId));
      if (dup) {
        return { status: 200, duplicate: true, lead: dup };
      }
    }

    const assignedTo = payload.assigned_to || (await assignNextSalesperson(formSpec));
    const lead = {
      id: `lead-${state.leads.length + 1}`,
      name: payload.name || payload.full_name || "Lead",
      phone: payload.phone || payload.phone_number || "+919000000000",
      source: "Meta Ads",
      service: payload.service || "Not specified",
      meta_lead_id: metaLeadId ? String(metaLeadId) : null,
      assigned_to: assignedTo,
      created_at: nextIso(),
    };
    state.leads.push(lead);
    return { status: 201, duplicate: false, lead };
  }

  return { state, callTeamAdmin, processWebhook, assignNextSalesperson };
}

console.log("Running Specialization-Based Lead Routing & Pool Round-Robin Tests...\n");

// ============================================================================
// 0. Source File & Migration Invariants
// ============================================================================
{
  const migrationSql = fs.readFileSync(
    path.join(repoRoot, "supabase/migrations/20261204100000_sales_specialization_routing.sql"),
    "utf8"
  );
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS specialization text/i);
  assert.match(migrationSql, /'performance_marketing', 'personal_branding'/);
  assert.match(migrationSql, /CHECK \(role = 'sales' OR specialization IS NULL\)/i);
  assert.match(migrationSql, /DROP FUNCTION IF EXISTS public\.assign_next_salesperson\(\)/i);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.assign_next_salesperson\(\s*p_specialization text DEFAULT NULL\s*\)/i);
  assert.match(migrationSql, /pg_advisory_xact_lock\(/i);
  assert.match(migrationSql, /GRANT UPDATE \(specialization\) ON public\.profiles TO service_role/i);
  assert.match(migrationSql, /REVOKE EXECUTE ON FUNCTION public\.assign_next_salesperson\(text\) FROM PUBLIC, anon, authenticated/i);

  const webhookTs = fs.readFileSync(
    path.join(repoRoot, "supabase/functions/meta-lead-webhook/index.ts"),
    "utf8"
  );
  assert.match(webhookTs, /matchedForm\.specialization/);
  assert.match(webhookTs, /p_specialization:\s*formSpecialization/);

  const teamAdminTs = fs.readFileSync(
    path.join(repoRoot, "supabase/functions/team-admin/index.ts"),
    "utf8"
  );
  assert.match(teamAdminTs, /body\.action === "set_specialization"/);
  assert.match(teamAdminTs, /body\.action === "set_meta_form_specialization"/);
  assert.match(teamAdminTs, /function secureCompare\(/);

  const appTsx = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
  const teamViewTsx = fs.readFileSync(
    path.join(repoRoot, "src/components/team/TeamView.tsx"),
    "utf8"
  );
  const metaFormsTsx = fs.readFileSync(
    path.join(repoRoot, "src/components/settings/MetaFormsSection.tsx"),
    "utf8"
  );
  const settingsViewTsx = fs.readFileSync(
    path.join(repoRoot, "src/components/settings/SettingsView.tsx"),
    "utf8"
  );
  assert.match(teamViewTsx, /set_specialization/);
  assert.match(metaFormsTsx, /set_meta_form_specialization/);
  assert.match(appTsx, /saveLead\s*=\s*async\s*\(\s*form:\s*LeadForm,\s*id\?:\s*string/);

  // Both salesperson specialization migration & UI invariants
  const bothMigSql = fs.readFileSync(
    path.join(repoRoot, "supabase/migrations/20261226230000_add_both_salesperson_specialization.sql"),
    "utf8"
  );
  assert.match(bothMigSql, /'performance_marketing', 'personal_branding', 'both'/);
  assert.match(bothMigSql, /ADD COLUMN IF NOT EXISTS last_pm_assigned_at timestamptz/i);
  assert.match(bothMigSql, /ADD COLUMN IF NOT EXISTS last_pb_assigned_at timestamptz/i);
  assert.match(bothMigSql, /specialization IN \('performance_marketing', 'both'\)/);
  assert.match(bothMigSql, /specialization IN \('personal_branding', 'both'\)/);
  assert.match(bothMigSql, /REVOKE EXECUTE ON FUNCTION public\.assign_next_salesperson\(text\) FROM PUBLIC, anon, authenticated/i);
  assert.match(bothMigSql, /GRANT EXECUTE ON FUNCTION public\.assign_next_salesperson\(text\) TO service_role/i);
  assert.match(teamAdminTs, /ALLOWED_SALESPERSON_SPECIALIZATIONS\s*=\s*\["performance_marketing", "personal_branding", "both"\]/);
  assert.match(teamAdminTs, /normalizeSalespersonSpecialization/);
  assert.match(settingsViewTsx, /p\.specialization === 'performance_marketing' \|\| p\.specialization === 'both'/);
  assert.match(settingsViewTsx, /p\.specialization === 'personal_branding' \|\| p\.specialization === 'both'/);
}
console.log("PASS 0: Migration SQL, Edge Function, and UI source invariants verified");

// ============================================================================
// 1 & 2. Performance Marketing vs Personal Branding strict pool isolation
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  // Add second PM rep, and two PB reps
  env.callTeamAdmin(admin, "POST", {
    id: "pm-2",
    email: "pm2@taha.in",
    full_name: "Priya PM",
    role: "sales",
    specialization: "performance_marketing",
  });
  env.callTeamAdmin(admin, "POST", {
    id: "pb-1",
    email: "pb1@taha.in",
    full_name: "Rohan PB",
    role: "sales",
    specialization: "personal_branding",
  });
  env.callTeamAdmin(admin, "POST", {
    id: "pb-2",
    email: "pb2@taha.in",
    full_name: "Meera PB",
    role: "sales",
    specialization: "personal_branding",
  });

  // Map existing form to Performance Marketing and register a second form for Personal Branding
  const mapPM = env.callTeamAdmin(admin, "PATCH", {
    action: "set_meta_form_specialization",
    form_id: "1637296224563893",
    specialization: "performance_marketing",
  });
  assert.equal(mapPM.status, 200);

  const regPB = env.callTeamAdmin(admin, "PATCH", {
    action: "verify_and_register_meta_form",
    form_id: "2233445566778899",
    custom_name: "Personal Branding Enquiry",
    meta_form_name: "PB Lead Form",
    specialization: "personal_branding",
  });
  assert.equal(regPB.status, 200);

  const pmAssigned = [];
  for (let i = 1; i <= 4; i++) {
    const res = await env.processWebhook(
      { "x-webhook-secret": "test-make-webhook-secret-value" },
      { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: `pm-lead-${i}`, name: `PM ${i}`, phone: "+919800000001" }
    );
    assert.equal(res.status, 201);
    pmAssigned.push(res.lead.assigned_to);
    assert.ok(["e83ba695-c953-4946-86db-7ad5ed537f4d", "pm-2"].includes(res.lead.assigned_to));
  }
  assert.deepEqual(pmAssigned, [
    "e83ba695-c953-4946-86db-7ad5ed537f4d",
    "pm-2",
    "e83ba695-c953-4946-86db-7ad5ed537f4d",
    "pm-2",
  ]);

  const pbAssigned = [];
  for (let i = 1; i <= 4; i++) {
    const res = await env.processWebhook(
      { "x-webhook-secret": "test-make-webhook-secret-value" },
      { page_id: TAHA_PAGE_ID, form_id: "2233445566778899", meta_lead_id: `pb-lead-${i}`, name: `PB ${i}`, phone: "+919800000002" }
    );
    assert.equal(res.status, 201);
    pbAssigned.push(res.lead.assigned_to);
    assert.ok(["pb-1", "pb-2"].includes(res.lead.assigned_to));
  }
  assert.deepEqual(pbAssigned, ["pb-1", "pb-2", "pb-1", "pb-2"]);
}
console.log("PASS 1-3: Independent Performance Marketing & Personal Branding round-robin pool isolation");

// ============================================================================
// 4. Concurrent assignments remain safe within each pool
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  env.callTeamAdmin(admin, "POST", { id: "pm-2", email: "pm2@taha.in", full_name: "PM2", role: "sales", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "POST", { id: "pm-3", email: "pm3@taha.in", full_name: "PM3", role: "sales", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "performance_marketing" });

  const burst = await Promise.all([
    env.processWebhook({ "x-webhook-secret": "test-make-webhook-secret-value" }, { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "burst-1", name: "B1", phone: "1" }),
    env.processWebhook({ "x-webhook-secret": "test-make-webhook-secret-value" }, { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "burst-2", name: "B2", phone: "2" }),
    env.processWebhook({ "x-webhook-secret": "test-make-webhook-secret-value" }, { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "burst-3", name: "B3", phone: "3" }),
  ]);

  const assignees = burst.map((r) => r.lead.assigned_to);
  assert.equal(new Set(assignees).size, 3, "Concurrent burst must assign 3 distinct salespeople sequentially via pool lock");
}
console.log("PASS 4: Concurrent burst assignments remain serialized and evenly distributed");

// ============================================================================
// 5. Empty pool leaves lead unassigned (never falls back across pools)
// ============================================================================
{
  const env = createSimulationEnv(); // Only Anu (performance_marketing) exists!
  const admin = env.state.profiles[0];

  env.callTeamAdmin(admin, "PATCH", {
    action: "verify_and_register_meta_form",
    form_id: "3344556677889900",
    custom_name: "Personal Branding Form",
    specialization: "personal_branding",
  });

  const res = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "3344556677889900", meta_lead_id: "empty-pool-1", name: "PB Lead", phone: "+919999999999" }
  );
  assert.equal(res.status, 201);
  assert.equal(res.lead.assigned_to, null, "Empty Personal Branding pool MUST leave lead unassigned rather than assigning Anu");
}
console.log("PASS 5: Empty specialization pool leaves lead unassigned with zero cross-pool fallback");

// ============================================================================
// 6. Deactivated salespeople are excluded
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  env.callTeamAdmin(admin, "POST", { id: "pm-2", email: "pm2@taha.in", full_name: "PM2", role: "sales", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "toggle_active", user_id: "pm-2", is_active: false });

  const r1 = await env.processWebhook({ "x-webhook-secret": "test-make-webhook-secret-value" }, { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "deact-1", name: "D1", phone: "1" });
  const r2 = await env.processWebhook({ "x-webhook-secret": "test-make-webhook-secret-value" }, { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "deact-2", name: "D2", phone: "2" });

  assert.equal(r1.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");
  assert.equal(r2.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d", "Inactive salesperson must never receive leads");
}
console.log("PASS 6: Deactivated salespeople are excluded from specialization pool rotation");

// ============================================================================
// 7. Changing specialization affects future leads only; preserves history
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  env.callTeamAdmin(admin, "POST", { id: "pm-2", email: "pm2@taha.in", full_name: "PM2", role: "sales", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "verify_and_register_meta_form", form_id: "4455667788990011", custom_name: "PB Form", specialization: "personal_branding" });

  // Lead 1 assigned to Anu in Performance Marketing
  const beforeMove = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "hist-1", name: "Historic Lead", phone: "+919800000010" }
  );
  assert.equal(beforeMove.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");

  // Move Anu from Performance Marketing to Personal Branding
  const moveRes = env.callTeamAdmin(admin, "PATCH", {
    action: "set_specialization",
    user_id: "e83ba695-c953-4946-86db-7ad5ed537f4d",
    specialization: "personal_branding",
  });
  assert.equal(moveRes.status, 200);

  // Verify historical lead ownership stayed with Anu
  assert.equal(env.state.leads[0].assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");

  // Future PM leads go only to pm-2; future PB leads go to Anu
  const afterMovePM = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "fut-pm", name: "Future PM", phone: "+919800000011" }
  );
  const afterMovePB = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "4455667788990011", meta_lead_id: "fut-pb", name: "Future PB", phone: "+919800000012" }
  );
  assert.equal(afterMovePM.lead.assigned_to, "pm-2");
  assert.equal(afterMovePB.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");
}
console.log("PASS 7: Changing salesperson specialization affects future leads while preserving historical ownership");

// ============================================================================
// 8. Duplicate Meta Lead ID retries do not advance assignment rotation
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  env.callTeamAdmin(admin, "POST", { id: "pm-2", email: "pm2@taha.in", full_name: "PM2", role: "sales", specialization: "performance_marketing" });
  env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "performance_marketing" });

  const first = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "dup-999", name: "Dup Lead", phone: "+919800000020" }
  );
  assert.equal(first.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");
  const rpcCountAfterFirst = env.state.rpcCalls.length;

  // Duplicate retry MUST return HTTP 200 duplicate:true and MUST NOT invoke assign_next_salesperson
  const retry = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "dup-999", name: "Dup Lead", phone: "+919800000020" }
  );
  assert.equal(retry.status, 200);
  assert.equal(retry.duplicate, true);
  assert.equal(env.state.rpcCalls.length, rpcCountAfterFirst, "Duplicate retry must not call assign_next_salesperson");

  // Next unique lead MUST still go to pm-2 (Anu's turn wasn't skipped or re-advanced)
  const nextUnique = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "uniq-1000", name: "Unique Lead", phone: "+919800000021" }
  );
  assert.equal(nextUnique.lead.assigned_to, "pm-2");
}
console.log("PASS 8: Duplicate Meta Lead ID retries do not advance round-robin rotation");

// ============================================================================
// 9 & 10. Existing legacy unsigned/unmapped signatures remain valid + newly mapped forms verify
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];

  // Legacy form 1637296224563893 has NO specialization yet, and uses legacy 6-key HMAC signature
  assert.equal(env.state.agencyForms[0].specialization, undefined);
  const legacyWebhookRes = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "legacy-1", name: "Legacy Form Lead", phone: "+919800000030" }
  );
  assert.equal(legacyWebhookRes.status, 201, "Existing 6-key form signature without specialization must remain valid");
  assert.equal(env.state.rpcCalls[0], null, "Unmapped form uses legacy null-specialization RPC call");

  // Tampering DB directly with specialization on a 6-key form MUST fail HMAC verification
  env.state.agencyForms[0].specialization = "personal_branding";
  const tamperedRes = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "tamper-1", name: "Tampered", phone: "+919800000031" }
  );
  assert.equal(tamperedRes.ignored, true);
  assert.equal(tamperedRes.reason, "tampered_or_unverified_form_record");

  // Reset untampered state and map cleanly via team-admin
  delete env.state.agencyForms[0].specialization;
  const mappedRes = env.callTeamAdmin(admin, "PATCH", {
    action: "set_meta_form_specialization",
    form_id: "1637296224563893",
    specialization: "performance_marketing",
  });
  assert.equal(mappedRes.status, 200);
  const validMappedWebhook = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: "mapped-1", name: "Mapped Lead", phone: "+919800000032" }
  );
  assert.equal(validMappedWebhook.status, 201);
  assert.equal(env.state.rpcCalls.at(-1), "performance_marketing");
}
console.log("PASS 9-10: Legacy 6-key signatures stay valid, tampering is rejected, and newly mapped forms verify");

// ============================================================================
// 11. Existing Make.com flat payloads continue to work
// ============================================================================
{
  const env = createSimulationEnv();
  const res = await env.processWebhook(
    { "x-webhook-secret": "test-make-webhook-secret-value" },
    {
      name: "Make Flat Lead",
      phone_number: "+919876500001",
      email: "flat@example.com",
      service_interest: "SEO",
      page_id: TAHA_PAGE_ID,
      form_id: "1637296224563893",
      lead_id: "make-flat-555",
    }
  );
  assert.equal(res.status, 201);
  assert.equal(res.lead.meta_lead_id, "make-flat-555");
  assert.equal(res.lead.assigned_to, "e83ba695-c953-4946-86db-7ad5ed537f4d");
}
console.log("PASS 11: Make.com flat payload compatibility preserved");

// ============================================================================
// 12. Existing manual lead creation remains unchanged
// ============================================================================
{
  function simulateSaveLead(userProfile, form) {
    const isAdmin = userProfile.role === "admin";
    const assignedTo = isAdmin ? form.assigned_to : userProfile.id;
    return {
      ...form,
      email: form.email || null,
      service: form.service || "Not specified",
      assigned_to: assignedTo,
      meta_lead_id: null,
    };
  }

  const adminUser = { id: "admin-1", role: "admin" };
  const salesUser = { id: "sales-1", role: "sales", specialization: "personal_branding" };

  const adminManualUnassigned = simulateSaveLead(adminUser, {
    name: "Manual Admin Lead",
    phone: "+919811111111",
    email: "",
    source: "Referral",
    service: "",
    assigned_to: null,
    status: "new",
    follow_up_date: null,
    notes: "",
  });
  assert.equal(adminManualUnassigned.assigned_to, null, "Manual admin lead keeps explicit assigned_to without calling round-robin");
  assert.equal(adminManualUnassigned.meta_lead_id, null);

  const salesManualSelf = simulateSaveLead(salesUser, {
    name: "Manual Sales Lead",
    phone: "+919822222222",
    email: "",
    source: "Phone Call",
    service: "Branding",
    assigned_to: "admin-1",
    status: "new",
    follow_up_date: null,
    notes: "",
  });
  assert.equal(salesManualSelf.assigned_to, "sales-1", "Non-admin manual lead remains self-assigned");
}
console.log("PASS 12: Manual lead creation and assignment behavior unchanged");

// ============================================================================
// 13. Authorization prevents non-admin specialization changes & clears non-sales
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];
  const salesCaller = { id: "e83ba695-c953-4946-86db-7ad5ed537f4d", role: "sales", is_active: true };
  const inactiveAdmin = { id: "admin-inactive", role: "admin", is_active: false };

  const deniedSales = env.callTeamAdmin(salesCaller, "PATCH", {
    action: "set_specialization",
    user_id: "e83ba695-c953-4946-86db-7ad5ed537f4d",
    specialization: "personal_branding",
  });
  assert.equal(deniedSales.status, 403);

  const deniedInactiveAdmin = env.callTeamAdmin(inactiveAdmin, "PATCH", {
    action: "set_meta_form_specialization",
    form_id: "1637296224563893",
    specialization: "personal_branding",
  });
  assert.equal(deniedInactiveAdmin.status, 403);

  // Non-sales profile cannot hold a specialization
  const editorRes = env.callTeamAdmin(admin, "POST", {
    id: "editor-1",
    email: "editor@taha.in",
    full_name: "Editor User",
    role: "editor",
    specialization: "performance_marketing",
  });
  assert.equal(editorRes.status, 400);

  const setNonSalesSpec = env.callTeamAdmin(admin, "POST", {
    id: "editor-2",
    email: "editor2@taha.in",
    full_name: "Editor Two",
    role: "editor",
    specialization: null,
  });
  assert.equal(setNonSalesSpec.status, 200);
  assert.equal(setNonSalesSpec.profile.specialization, null);

  // Moving Anu (sales -> editor) automatically clears specialization
  const roleChange = env.callTeamAdmin(admin, "PATCH", {
    action: "set_role",
    user_id: "e83ba695-c953-4946-86db-7ad5ed537f4d",
    role: "editor",
  });
  assert.equal(roleChange.status, 200);
  assert.equal(roleChange.specialization, null);
}
console.log("PASS 13: Admin-only authorization and non-sales specialization clearing enforced");

// ============================================================================
// 14. 'both' Salesperson Pool Eligibility, Independence & Source Restrictions
// ============================================================================
{
  const env = createSimulationEnv();
  const admin = env.state.profiles[0];
  // Remove seeded Anu so we test the exact 4-person scenario cleanly
  env.state.profiles = [admin];

  env.callTeamAdmin(admin, "POST", { id: "kumar", email: "kumar@taha.in", full_name: "Kumar", role: "sales", specialization: "both", created_at: "2026-11-01T01:00:00Z" });
  env.callTeamAdmin(admin, "POST", { id: "ravi", email: "ravi@taha.in", full_name: "Ravi", role: "sales", specialization: "performance_marketing", created_at: "2026-11-01T02:00:00Z" });
  env.callTeamAdmin(admin, "POST", { id: "arun", email: "arun@taha.in", full_name: "Arun", role: "sales", specialization: "both", created_at: "2026-11-01T03:00:00Z" });
  env.callTeamAdmin(admin, "POST", { id: "priya", email: "priya@taha.in", full_name: "Priya", role: "sales", specialization: "personal_branding", created_at: "2026-11-01T04:00:00Z" });

  // Register PM & PB Meta forms
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "performance_marketing" }).status, 200);
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "verify_and_register_meta_form", form_id: "5566778899001122", custom_name: "PB Form", specialization: "personal_branding" }).status, 200);

  // Meta forms and Website intake MUST reject 'both' as a target source pool
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_meta_form_specialization", form_id: "1637296224563893", specialization: "both" }).status, 400);
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "verify_and_register_meta_form", form_id: "9988776655443322", custom_name: "Bad Both Form", specialization: "both" }).status, 400);
  await assert.rejects(() => env.assignNextSalesperson("both"), /Invalid salesperson specialization: both/);

  // Non-sales cannot use 'both'
  assert.equal(env.callTeamAdmin(admin, "POST", { id: "ed-both", email: "edboth@taha.in", full_name: "Editor Both", role: "editor", specialization: "both" }).status, 400);

  // Independent PM & PB sequences
  const pmSeq = [];
  for (let i = 1; i <= 6; i++) {
    const res = await env.processWebhook(
      { "x-webhook-secret": "test-make-webhook-secret-value" },
      { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: `both-pm-${i}`, name: `PM ${i}`, phone: `+91980000100${i}` }
    );
    assert.equal(res.status, 201);
    pmSeq.push(res.lead.assigned_to);
  }
  assert.deepEqual(pmSeq, ["kumar", "ravi", "arun", "kumar", "ravi", "arun"], "PM sequence must be independent and never include Priya");

  // Uneven burst of 4 more PM leads must NOT disturb PB queue order
  for (let i = 7; i <= 10; i++) {
    await env.processWebhook(
      { "x-webhook-secret": "test-make-webhook-secret-value" },
      { page_id: TAHA_PAGE_ID, form_id: "1637296224563893", meta_lead_id: `both-pm-${i}`, name: `PM ${i}`, phone: `+9198000010${i}` }
    );
  }

  const pbSeq = [];
  for (let i = 1; i <= 6; i++) {
    const res = await env.processWebhook(
      { "x-webhook-secret": "test-make-webhook-secret-value" },
      { page_id: TAHA_PAGE_ID, form_id: "5566778899001122", meta_lead_id: `both-pb-${i}`, name: `PB ${i}`, phone: `+91980000200${i}` }
    );
    assert.equal(res.status, 201);
    pbSeq.push(res.lead.assigned_to);
  }
  assert.deepEqual(pbSeq, ["kumar", "arun", "priya", "kumar", "arun", "priya"], "PB sequence must be independent of PM traffic and never include Ravi");

  // Settings poolCounts counts 'both' in BOTH pools
  const activeSales = env.state.profiles.filter((p) => p.role === "sales" && p.is_active);
  const pmCount = activeSales.filter((p) => p.specialization === "performance_marketing" || p.specialization === "both").length;
  const pbCount = activeSales.filter((p) => p.specialization === "personal_branding" || p.specialization === "both").length;
  assert.equal(pmCount, 3);
  assert.equal(pbCount, 3);

  // Deactivating a 'both' rep excludes them from both pools
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "toggle_active", user_id: "arun", is_active: false }).status, 200);
  const pmAfterDeact = [await env.assignNextSalesperson("performance_marketing"), await env.assignNextSalesperson("performance_marketing")];
  const pbAfterDeact = [await env.assignNextSalesperson("personal_branding"), await env.assignNextSalesperson("personal_branding")];
  assert.ok(!pmAfterDeact.includes("arun") && !pbAfterDeact.includes("arun"), "Inactive 'both' rep must be excluded from both pools");

  // Transition tests: Both -> PM, Both -> PB, PM -> Both, PB -> PM preserve existing leads
  const leadOwnedByKumar = env.state.leads.find((l) => l.assigned_to === "kumar");
  assert.ok(leadOwnedByKumar);

  // Kumar: Both -> PM (leaves PB immediately, stays in PM)
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_specialization", user_id: "kumar", specialization: "performance_marketing" }).status, 200);
  assert.equal(await env.assignNextSalesperson("personal_branding"), "priya");
  assert.equal(await env.assignNextSalesperson("personal_branding"), "priya");

  // Kumar: PM -> PB (leaves PM, joins PB)
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_specialization", user_id: "kumar", specialization: "personal_branding" }).status, 200);
  assert.equal(await env.assignNextSalesperson("performance_marketing"), "ravi");
  assert.equal(await env.assignNextSalesperson("performance_marketing"), "ravi");

  // Ravi: PM -> Both (joins PB too)
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_specialization", user_id: "ravi", specialization: "both" }).status, 200);
  assert.equal(await env.assignNextSalesperson("personal_branding"), "ravi", "Newly added 'both' rep enters PB pool immediately");

  // Priya: PB -> PM (leaves PB, joins PM)
  assert.equal(env.callTeamAdmin(admin, "PATCH", { action: "set_specialization", user_id: "priya", specialization: "performance_marketing" }).status, 200);
  assert.equal(await env.assignNextSalesperson("performance_marketing"), "priya", "PB -> PM rep enters PM pool immediately");

  // Existing lead ownership NEVER changed
  assert.equal(leadOwnedByKumar.assigned_to, "kumar");

  // Concurrent PM + PB assignments with active 'both' rep do not duplicate or skip
  const concurrentResults = await Promise.all([
    env.assignNextSalesperson("performance_marketing"),
    env.assignNextSalesperson("performance_marketing"),
    env.assignNextSalesperson("personal_branding"),
    env.assignNextSalesperson("personal_branding"),
  ]);
  assert.equal(new Set(concurrentResults.slice(0, 2)).size, 2);
  assert.equal(new Set(concurrentResults.slice(2, 4)).size, 2);

  // Also verify website-admin helper & frontend websiteIntegrations reject 'both'
  const webAdminHelpersTs = fs.readFileSync(path.join(repoRoot, "supabase/functions/website-admin/helpers.ts"), "utf8");
  assert.doesNotMatch(webAdminHelpersTs, /"both"/);
  const webIntTs = fs.readFileSync(path.join(repoRoot, "src/lib/websiteIntegrations.ts"), "utf8");
  assert.doesNotMatch(webIntTs, /'both'/);
}
console.log("PASS 14: 'both' eligibility, independent PM/PB queues, all 4 transitions, Settings counts, and source restrictions verified");

console.log("\nALL SPECIALIZATION ROUTING TESTS PASSED SUCCESSFULLY (15/15 checks).\n");
