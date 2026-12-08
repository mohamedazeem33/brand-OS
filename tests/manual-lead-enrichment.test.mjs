// ============================================================================
// Safe Manual-Lead Enrichment, Concurrency, Routing & Frontend Override Suite
//
// Tests:
// 1. Exact Meta Lead ID deduplication (no new lead, no rotation advance)
// 2. Canonical service compatibility (RAP/PM, PB/Personal Branding, Both, Not specified, custom)
// 3. 7-day symmetric timestamp window & configurable window days
// 4. Eligible status filtering (excludes converted, lost, unqualified; case-insensitive)
// 5. History & sales workflow preservation + idempotent notes appending
// 6. New lead creation on different service, outside window, terminal, soft-deleted, ambiguous
// 7. Real async concurrency (Promise.all): same meta_lead_id vs different meta_lead_ids
// 8. Specialization-based pool routing isolation & zero rotation consumption on dup/enrich
// 9. Frontend manual-lead duplicate warning, explicit override, and cancel behaviour
// 10. Source invariants verifying PR #4, PR #5, and PR #7 remain intact
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const DEFAULT_MANUAL_ENRICH_WINDOW_DAYS = 7;
const MIN_STANDARD_PHONE_DIGITS = 10;
const MIN_EXPLICIT_INTL_PHONE_DIGITS = 8;
const MAX_E164_PHONE_DIGITS = 15;
const TERMINAL_LEAD_STATUSES = new Set(["converted", "lost", "unqualified"]);

function isGenericServicePlaceholder(value) {
  if (!value || typeof value !== "string") return true;
  const clean = value.trim().toLowerCase();
  return (
    !clean ||
    clean === "meta form lead" ||
    clean === "meta lead" ||
    clean === "not specified" ||
    clean === "n/a" ||
    clean === "none"
  );
}

function normalizeLeadName(value) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeLeadPhone(value) {
  const trimmed = value.trim();
  let digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("00") && digits.startsWith("00") && digits.length > 2) {
    digits = digits.slice(2);
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

function isMatchablePhone(rawValue, normalizedDigits) {
  if (!normalizedDigits || normalizedDigits.length > MAX_E164_PHONE_DIGITS) {
    return false;
  }
  if (normalizedDigits.length >= MIN_STANDARD_PHONE_DIGITS) {
    return true;
  }
  const trimmed = rawValue.trim();
  const hasExplicitIntlPrefix = trimmed.startsWith("+") || trimmed.startsWith("00");
  return hasExplicitIntlPrefix && normalizedDigits.length >= MIN_EXPLICIT_INTL_PHONE_DIGITS;
}

function isEligibleEnrichmentStatus(status) {
  const clean = (status || "").trim().toLowerCase();
  return clean.length > 0 && !TERMINAL_LEAD_STATUSES.has(clean);
}

function isWithinEnrichmentWindow(candidateTimestamp, incomingTimestamp, windowDays = DEFAULT_MANUAL_ENRICH_WINDOW_DAYS) {
  if (!candidateTimestamp || !incomingTimestamp) return false;
  const candidateMs = new Date(candidateTimestamp).getTime();
  const incomingMs = new Date(incomingTimestamp).getTime();
  if (Number.isNaN(candidateMs) || Number.isNaN(incomingMs)) return false;
  return Math.abs(candidateMs - incomingMs) <= windowDays * 24 * 60 * 60 * 1000;
}

function normalizeCanonicalService(raw, fallbackSpecialization = null) {
  const clean = (raw || "").normalize("NFKC").trim().toLowerCase();
  const primary = clean.split("|")[0].trim();
  const token = primary.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

  if (
    !token ||
    token === "not specified" ||
    token === "meta form lead" ||
    token === "meta lead" ||
    token === "n/a" ||
    token === "none"
  ) {
    if (fallbackSpecialization === "performance_marketing") return { kind: "performance_marketing" };
    if (fallbackSpecialization === "personal_branding") return { kind: "personal_branding" };
    return { kind: "unspecified" };
  }

  if (
    token === "both" ||
    token === "pm and pb" ||
    token === "pb and pm" ||
    token === "performance marketing and personal branding"
  ) {
    return { kind: "both" };
  }

  if (
    token === "performance marketing" ||
    token === "rap" ||
    token === "rap program" ||
    token.startsWith("rap ") ||
    token === "pm"
  ) {
    return { kind: "performance_marketing" };
  }

  if (
    token === "personal branding" ||
    token === "pb" ||
    token === "pb program" ||
    token.startsWith("pb ")
  ) {
    return { kind: "personal_branding" };
  }

  return { kind: "custom", value: token };
}

function areServicesCompatible(manualService, incomingService) {
  if (manualService.kind === "unspecified" || incomingService.kind === "unspecified") {
    return true;
  }
  if (manualService.kind === "both") {
    return (
      incomingService.kind === "performance_marketing" ||
      incomingService.kind === "personal_branding" ||
      incomingService.kind === "both"
    );
  }
  if (incomingService.kind === "both") {
    return (
      manualService.kind === "performance_marketing" ||
      manualService.kind === "personal_branding"
    );
  }
  if (manualService.kind !== incomingService.kind) {
    return false;
  }
  if (manualService.kind === "custom" && incomingService.kind === "custom") {
    return manualService.value === incomingService.value;
  }
  return true;
}

function appendMetaNotesSafely(existingNotes, incomingNotes) {
  const existing = (existingNotes || "").trim();
  const incoming = (incomingNotes || "").trim();
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (existing.includes(incoming)) return existing;
  return `${existing}\n\n${incoming}`;
}

/**
 * Stateful async simulator mirroring Postgres unique index on meta_lead_id,
 * conditional UPDATE, pool-scoped round-robin RPC, call logs, clients,
 * and frontend saveLead duplicate check.
 */
function createEnrichmentTestEnv(windowDays = DEFAULT_MANUAL_ENRICH_WINDOW_DAYS) {
  let seq = 1;
  let clockMs = Date.parse("2026-12-08T10:00:00.000Z");

  const state = {
    profiles: [
      { id: "pm-anu", full_name: "Anu", role: "sales", is_active: true, specialization: "performance_marketing", last_assigned_at: null, created_at: "2026-10-01T00:00:00Z" },
      { id: "pm-raj", full_name: "Raj", role: "sales", is_active: true, specialization: "performance_marketing", last_assigned_at: null, created_at: "2026-10-02T00:00:00Z" },
      { id: "pb-meera", full_name: "Meera", role: "sales", is_active: true, specialization: "personal_branding", last_assigned_at: null, created_at: "2026-10-03T00:00:00Z" },
    ],
    leads: [],
    callLogs: [],
    clients: [],
    rotationCalls: [],
    warnings: [],
  };

  function assignNextSalesperson(specialization) {
    state.rotationCalls.push(specialization);
    const eligible = state.profiles
      .filter((p) => p.role === "sales" && p.is_active && (!specialization || p.specialization === specialization))
      .sort((a, b) => {
        if (a.last_assigned_at === null && b.last_assigned_at !== null) return -1;
        if (a.last_assigned_at !== null && b.last_assigned_at === null) return 1;
        if (a.last_assigned_at !== b.last_assigned_at) {
          return String(a.last_assigned_at).localeCompare(String(b.last_assigned_at));
        }
        return a.created_at.localeCompare(b.created_at);
      });
    if (eligible.length === 0) return null;
    eligible[0].last_assigned_at = new Date((clockMs += 1000)).toISOString();
    return eligible[0].id;
  }

  function seedManualLead(overrides = {}) {
    const id = overrides.id || `manual-${seq++}`;
    const lead = {
      id,
      name: "Arjun Nair",
      phone: "9876543210",
      email: null,
      source: "Other",
      service: "RAP",
      status: "follow_up",
      assigned_to: "pm-anu",
      follow_up_date: "2026-12-10",
      next_follow_up_at: "2026-12-10T09:00:00.000Z",
      qualification_status: "qualified",
      notes: "Entered from Excel sheet; spoke briefly.",
      created_at: "2026-12-06T09:00:00.000Z",
      received_at: "2026-12-06T09:00:00.000Z",
      created_by: "pm-anu",
      meta_lead_id: null,
      deleted_at: null,
      ...overrides,
    };
    state.leads.push(lead);
    return lead;
  }

  async function processIncomingMetaLead(job, options = {}) {
    const yieldDelayMs = options.yieldDelayMs ?? 0;

    // 1. Exact meta_lead_id duplicate check
    if (job.meta_lead_id) {
      const existing = state.leads.find((l) => l.meta_lead_id === job.meta_lead_id);
      if (existing) {
        return { status: 200, success: true, duplicate: true, lead: existing };
      }
    }

    const compiledNotes = job.compiledNotes || "--- Form Responses ---\nCity: Kochi\n\n--- Meta Form Data ---\nForm ID: " + job.form_id;
    const receivedAt = job.received_at || "2026-12-08T10:00:00.000Z";
    const formSpecialization = job.formSpecialization ?? null;
    const leadService = !isGenericServicePlaceholder(job.service)
      ? job.service
      : (formSpecialization === "performance_marketing"
        ? "Performance Marketing"
        : (formSpecialization === "personal_branding" ? "Personal Branding" : "Not specified"));

    // 2. Safe manual-lead enrichment
    if (job.meta_lead_id) {
      const normalizedIncomingName = normalizeLeadName(job.name);
      const normalizedIncomingPhone = normalizeLeadPhone(job.phone);
      const incomingCanonicalService = normalizeCanonicalService(leadService, formSpecialization);

      if (normalizedIncomingName && isMatchablePhone(job.phone, normalizedIncomingPhone)) {
        const matchingManualLeads = state.leads.filter((candidate) => {
          if (candidate.meta_lead_id !== null || candidate.deleted_at !== null) return false;
          if (!isEligibleEnrichmentStatus(candidate.status)) return false;
          if (normalizeLeadName(candidate.name) !== normalizedIncomingName) return false;
          const candidateNormPhone = normalizeLeadPhone(candidate.phone);
          if (!isMatchablePhone(candidate.phone, candidateNormPhone) || candidateNormPhone !== normalizedIncomingPhone) return false;
          if (!isWithinEnrichmentWindow(candidate.created_at, receivedAt, windowDays)) return false;
          return areServicesCompatible(normalizeCanonicalService(candidate.service), incomingCanonicalService);
        });

        // Simulate async network/DB round-trip before conditional UPDATE to expose real races
        if (yieldDelayMs > 0) {
          await new Promise((r) => setTimeout(r, yieldDelayMs));
        }

        if (matchingManualLeads.length === 1) {
          const target = matchingManualLeads[0];

          // Simulate Postgres conditional UPDATE + unique index on meta_lead_id
          const dupByMetaId = state.leads.find((l) => l.meta_lead_id === job.meta_lead_id);
          if (dupByMetaId) {
            // Simulates 23505 unique constraint violation on UPDATE
            return { status: 200, success: true, duplicate: true, lead: dupByMetaId };
          }

          if (target.meta_lead_id === null && target.deleted_at === null && isEligibleEnrichmentStatus(target.status)) {
            target.meta_lead_id = job.meta_lead_id;
            target.source = "Meta Ads";
            target.notes = appendMetaNotesSafely(target.notes, compiledNotes);
            if (!target.email && job.email) {
              target.email = job.email.toLowerCase();
            }
            if (isGenericServicePlaceholder(target.service) && !isGenericServicePlaceholder(leadService)) {
              target.service = leadService;
            }
            return { status: 200, success: true, duplicate: false, enriched: true, lead: target };
          }

          // Conditional UPDATE affected 0 rows -> re-check exact meta_lead_id
          const linkedLead = state.leads.find((l) => l.meta_lead_id === job.meta_lead_id);
          if (linkedLead) {
            return { status: 200, success: true, duplicate: true, lead: linkedLead };
          }
          // Different meta_lead_id claimed the manual lead -> fall through to new lead creation!
          state.warnings.push(`mid_flight_claim:${job.meta_lead_id}`);
        } else if (matchingManualLeads.length > 1) {
          state.warnings.push(`ambiguous:${matchingManualLeads.length}`);
        }
      }
    }

    // 3. New lead creation with specialization-scoped round-robin routing
    const dupBeforeInsert = job.meta_lead_id ? state.leads.find((l) => l.meta_lead_id === job.meta_lead_id) : null;
    if (dupBeforeInsert) {
      return { status: 200, success: true, duplicate: true, lead: dupBeforeInsert };
    }

    const assignedTo = assignNextSalesperson(formSpecialization);
    const newLead = {
      id: `meta-${seq++}`,
      name: job.name,
      phone: job.phone,
      email: job.email ? job.email.toLowerCase() : null,
      source: "Meta Ads",
      service: leadService,
      status: "new",
      assigned_to: assignedTo,
      follow_up_date: null,
      next_follow_up_at: null,
      qualification_status: null,
      notes: compiledNotes,
      created_at: new Date((clockMs += 1000)).toISOString(),
      received_at: receivedAt,
      created_by: "admin-1",
      meta_lead_id: job.meta_lead_id || null,
      deleted_at: null,
    };
    state.leads.push(newLead);
    return { status: 201, success: true, duplicate: false, enriched: false, lead: newLead };
  }

  function frontendSaveManualLead(form, options = {}) {
    const nowIso = options.nowIso || "2026-12-08T10:00:00.000Z";
    if (!options.allowDuplicate) {
      const normalizedName = normalizeLeadName(form.name);
      const normalizedPhone = normalizeLeadPhone(form.phone);
      const incomingService = normalizeCanonicalService(form.service);
      if (normalizedName && isMatchablePhone(form.phone, normalizedPhone)) {
        const matches = state.leads.filter((candidate) => {
          if (candidate.deleted_at) return false;
          if (!isEligibleEnrichmentStatus(candidate.status)) return false;
          if (normalizeLeadName(candidate.name) !== normalizedName) return false;
          const candidateNormPhone = normalizeLeadPhone(candidate.phone);
          if (!isMatchablePhone(candidate.phone, candidateNormPhone) || candidateNormPhone !== normalizedPhone) return false;
          if (!isWithinEnrichmentWindow(candidate.created_at, nowIso, windowDays)) return false;
          return areServicesCompatible(normalizeCanonicalService(candidate.service), incomingService);
        });
        if (matches.length > 0) {
          return { status: "duplicate_warning", matches };
        }
      }
    }

    const created = seedManualLead({
      ...form,
      service: form.service || "Not specified",
      created_at: nowIso,
      received_at: nowIso,
    });
    return { status: "saved", lead: created };
  }

  return { state, seedManualLead, processIncomingMetaLead, frontendSaveManualLead };
}

console.log("Running Safe Manual-Lead Enrichment, Concurrency & Frontend Override Tests...\n");

// 1. Exact duplicate handling
{
  const env = createEnrichmentTestEnv();
  const first = await env.processIncomingMetaLead({
    meta_lead_id: "meta-dup-001",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Divya Menon",
    phone: "+91 98950 11223",
    service: "Performance Marketing",
  });
  assert.equal(first.status, 201);
  assert.equal(env.state.leads.length, 1);
  assert.equal(env.state.rotationCalls.length, 1);

  const second = await env.processIncomingMetaLead({
    meta_lead_id: "meta-dup-001",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Divya Menon",
    phone: "+91 98950 11223",
    service: "Performance Marketing",
  });
  assert.equal(second.status, 200);
  assert.equal(second.duplicate, true);
  assert.equal(env.state.leads.length, 1, "Duplicate must not insert another lead");
  assert.equal(env.state.rotationCalls.length, 1, "Duplicate must not consume round-robin rotation");
}
console.log("PASS 1: Exact Meta Lead ID duplicate returns 200 without new row or rotation advance");

// 2. Canonical service compatibility matrix
{
  assert.equal(areServicesCompatible(normalizeCanonicalService("RAP"), normalizeCanonicalService("Performance Marketing")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("RAP Program | Industry: Education"), normalizeCanonicalService("performance_marketing")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("PM"), normalizeCanonicalService("RAP Program")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("PB"), normalizeCanonicalService("Personal Branding")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("personal_branding"), normalizeCanonicalService("PB")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("Both"), normalizeCanonicalService("Performance Marketing")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("BOTH"), normalizeCanonicalService("Personal Branding")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("Not specified"), normalizeCanonicalService("Performance Marketing")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService(""), normalizeCanonicalService("Personal Branding")), true);
  assert.equal(areServicesCompatible(normalizeCanonicalService("Meta Form Lead"), normalizeCanonicalService("Personal Branding")), true);
  // Explicit conflicts must NOT match
  assert.equal(areServicesCompatible(normalizeCanonicalService("PB"), normalizeCanonicalService("Performance Marketing")), false);
  assert.equal(areServicesCompatible(normalizeCanonicalService("RAP"), normalizeCanonicalService("Personal Branding")), false);
  assert.equal(areServicesCompatible(normalizeCanonicalService("Website Design"), normalizeCanonicalService("SEO")), false);
  assert.equal(areServicesCompatible(normalizeCanonicalService("Website Design"), normalizeCanonicalService("website   design")), true);
}
console.log("PASS 2: Canonical service compatibility matrix verified (RAP/PM, PB, Both, Not specified, custom)");

// 3. Successful enrichment + full history preservation + idempotent notes
{
  const env = createEnrichmentTestEnv();
  const manual = env.seedManualLead({
    name: "  Arjun   Nair ",
    phone: "9876543210",
    email: null,
    service: "RAP",
    status: "follow_up",
    assigned_to: "pm-anu",
    follow_up_date: "2026-12-10",
    next_follow_up_at: "2026-12-10T09:00:00.000Z",
    qualification_status: "qualified",
    notes: "Spoke on phone; interested in Q1 campaign.",
    created_at: "2026-12-04T09:00:00.000Z", // 4 days before incoming
    created_by: "pm-anu",
  });
  env.state.callLogs.push({ id: "log-1", lead_id: manual.id, notes: "Call #1 attended" });
  env.state.clients.push({ id: "client-hist-1", lead_id: "other-lead" });

  const metaNotes = "--- Form Responses ---\nCity: Kochi\nBudget: 40000+\n\n--- Meta Form Data ---\nForm ID: 1742662310804161";
  const res = await env.processIncomingMetaLead({
    meta_lead_id: "meta-enrich-001",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Arjun Nair",
    phone: "+91 98765-43210",
    email: "Arjun@Example.com",
    service: "Performance Marketing",
    received_at: "2026-12-08T08:00:00.000Z",
    compiledNotes: metaNotes,
  });

  assert.equal(res.status, 200);
  assert.equal(res.enriched, true);
  assert.equal(env.state.leads.length, 1);
  assert.equal(env.state.rotationCalls.length, 0, "Enrichment must not consume round-robin rotation");

  const updated = env.state.leads[0];
  assert.equal(updated.meta_lead_id, "meta-enrich-001");
  assert.equal(updated.source, "Meta Ads");
  assert.equal(updated.email, "arjun@example.com", "Missing email should be populated");
  assert.equal(updated.service, "RAP", "Explicit manual service should be preserved");
  assert.equal(updated.assigned_to, "pm-anu", "Assigned salesperson preserved");
  assert.equal(updated.status, "follow_up", "Lead status preserved");
  assert.equal(updated.follow_up_date, "2026-12-10", "Follow-up date preserved");
  assert.equal(updated.next_follow_up_at, "2026-12-10T09:00:00.000Z", "Next follow-up timestamp preserved");
  assert.equal(updated.qualification_status, "qualified", "Qualification status preserved");
  assert.equal(updated.created_at, "2026-12-04T09:00:00.000Z", "Created date preserved");
  assert.equal(updated.created_by, "pm-anu", "Creator preserved");
  assert.equal(env.state.callLogs.length, 1, "Call logs preserved");
  assert.ok(updated.notes.includes("Spoke on phone; interested in Q1 campaign."), "Existing notes preserved");
  assert.ok(updated.notes.includes("City: Kochi"), "Meta responses appended");

  // Idempotent notes helper check on retry
  const appendedAgain = appendMetaNotesSafely(updated.notes, metaNotes);
  assert.equal(appendedAgain, updated.notes, "Repeated Meta notes must not be duplicated");
}
console.log("PASS 3: Successful enrichment preserves all sales history, populates missing email, and appends notes idempotently");

// 4. Existing email preserved + Not specified service upgraded + PB/Both/international phone match
{
  const env = createEnrichmentTestEnv();
  const manualPb = env.seedManualLead({
    name: "Fatima Al Mansoor",
    phone: "+971 50 123 4567",
    email: "existing@company.ae",
    service: "Not specified",
    status: "new",
    assigned_to: "pb-meera",
    created_at: "2026-12-08T12:00:00.000Z", // 2 hours AFTER incoming (symmetric window)
  });

  const res = await env.processIncomingMetaLead({
    meta_lead_id: "meta-enrich-intl-002",
    form_id: "1742662310804161",
    formSpecialization: "personal_branding",
    name: "Fatima Al Mansoor",
    phone: "971501234567",
    email: "newemail@company.ae",
    service: "Personal Branding",
    received_at: "2026-12-08T10:00:00.000Z",
  });

  assert.equal(res.enriched, true);
  assert.equal(manualPb.email, "existing@company.ae", "Existing email must never be overwritten");
  assert.equal(manualPb.service, "Personal Branding", "Generic 'Not specified' service upgraded to incoming specific service");
}
console.log("PASS 4: Existing email preserved, generic service upgraded, international phone & symmetric window matched");

// 5. New lead creation cases: different service, outside 7-day window, terminal status, soft-deleted, name/phone mismatch, ambiguous
{
  const env = createEnrichmentTestEnv();

  // 5a. Different service (manual PB vs incoming Performance Marketing) -> new lead routed to PM pool
  env.seedManualLead({
    name: "Kiran Varma",
    phone: "9847001122",
    service: "PB",
    assigned_to: "pb-meera",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const diffSvc = await env.processIncomingMetaLead({
    meta_lead_id: "meta-diff-svc-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Kiran Varma",
    phone: "+919847001122",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(diffSvc.status, 201);
  assert.equal(diffSvc.enriched, false);
  assert.equal(diffSvc.lead.assigned_to, "pm-anu", "Different-service enquiry must route to incoming form's specialization pool, not previous lead's rep");

  // 5b. Same service outside 7 days (21 days old) -> new lead
  env.seedManualLead({
    name: "Suresh Babu",
    phone: "9847003344",
    service: "RAP",
    created_at: "2026-11-15T10:00:00.000Z",
  });
  const oldLead = await env.processIncomingMetaLead({
    meta_lead_id: "meta-old-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Suresh Babu",
    phone: "9847003344",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(oldLead.status, 201);
  assert.equal(oldLead.enriched, false, "Lead older than 7 days must not be enriched");

  // 5c. Terminal statuses (converted, lost, unqualified) excluded -> new lead
  for (const terminalStatus of ["converted", "lost", "unqualified", "Converted"]) {
    const tEnv = createEnrichmentTestEnv();
    tEnv.seedManualLead({
      name: "Neha Joseph",
      phone: "9847005566",
      service: "RAP",
      status: terminalStatus,
      created_at: "2026-12-07T10:00:00.000Z",
    });
    const res = await tEnv.processIncomingMetaLead({
      meta_lead_id: `meta-term-${terminalStatus}`,
      form_id: "1742662310804161",
      formSpecialization: "performance_marketing",
      name: "Neha Joseph",
      phone: "9847005566",
      service: "Performance Marketing",
      received_at: "2026-12-08T10:00:00.000Z",
    });
    assert.equal(res.status, 201, `Terminal status '${terminalStatus}' must create new lead`);
    assert.equal(res.enriched, false);
  }

  // 5d. Soft-deleted manual lead excluded -> new lead
  env.seedManualLead({
    name: "Deleted Person",
    phone: "9847007788",
    service: "RAP",
    deleted_at: "2026-12-07T12:00:00.000Z",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const delRes = await env.processIncomingMetaLead({
    meta_lead_id: "meta-del-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Deleted Person",
    phone: "9847007788",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(delRes.status, 201);
  assert.equal(delRes.enriched, false);

  // 5e. Phone-only match (different name) must NOT merge
  env.seedManualLead({
    name: "Person One",
    phone: "9847009900",
    service: "RAP",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const diffNameRes = await env.processIncomingMetaLead({
    meta_lead_id: "meta-diff-name-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Person Two",
    phone: "9847009900",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(diffNameRes.status, 201);
  assert.equal(diffNameRes.enriched, false);

  // 5f. Ambiguous (2 eligible manual matches within 7 days) -> create new lead, log warning
  const ambEnv = createEnrichmentTestEnv();
  ambEnv.seedManualLead({ name: "Ravi Kumar", phone: "9895112233", service: "RAP", created_at: "2026-12-06T10:00:00.000Z" });
  ambEnv.seedManualLead({ name: "Ravi Kumar", phone: "9895112233", service: "Performance Marketing", created_at: "2026-12-07T10:00:00.000Z" });
  const ambRes = await ambEnv.processIncomingMetaLead({
    meta_lead_id: "meta-amb-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Ravi Kumar",
    phone: "+91 9895112233",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(ambRes.status, 201);
  assert.equal(ambRes.enriched, false);
  assert.equal(ambEnv.state.leads.length, 3, "Ambiguous match must create a new lead rather than guessing or discarding");
  assert.ok(ambEnv.state.warnings.some((w) => w.startsWith("ambiguous:2")));
}
console.log("PASS 5: Non-matching, out-of-window, terminal, soft-deleted, phone-only, and ambiguous cases create new leads cleanly");

// 6. Real async concurrency tests (Promise.all with interleaved ticks)
{
  // 6a. Two concurrent requests with the SAME meta_lead_id targeting one manual lead
  const sameIdEnv = createEnrichmentTestEnv();
  sameIdEnv.seedManualLead({
    name: "Concurrent Same",
    phone: "9895000011",
    service: "RAP",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const [r1, r2] = await Promise.all([
    sameIdEnv.processIncomingMetaLead(
      { meta_lead_id: "meta-race-same", form_id: "1742662310804161", formSpecialization: "performance_marketing", name: "Concurrent Same", phone: "9895000011", service: "Performance Marketing", received_at: "2026-12-08T10:00:00.000Z" },
      { yieldDelayMs: 10 },
    ),
    sameIdEnv.processIncomingMetaLead(
      { meta_lead_id: "meta-race-same", form_id: "1742662310804161", formSpecialization: "performance_marketing", name: "Concurrent Same", phone: "9895000011", service: "Performance Marketing", received_at: "2026-12-08T10:00:00.000Z" },
      { yieldDelayMs: 15 },
    ),
  ]);
  assert.equal(sameIdEnv.state.leads.length, 1, "Same meta_lead_id race must result in exactly 1 lead");
  assert.equal(sameIdEnv.state.rotationCalls.length, 0, "Same meta_lead_id enrichment race must not advance round-robin");
  assert.equal([r1, r2].filter((r) => r.enriched).length, 1);
  assert.equal([r1, r2].filter((r) => r.duplicate).length, 1);

  // 6b. Two concurrent requests with DIFFERENT meta_lead_ids targeting the same manual lead
  const diffIdEnv = createEnrichmentTestEnv();
  diffIdEnv.seedManualLead({
    name: "Concurrent Diff",
    phone: "9895000022",
    service: "Both",
    assigned_to: "pm-anu",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const [d1, d2] = await Promise.all([
    diffIdEnv.processIncomingMetaLead(
      { meta_lead_id: "meta-race-A", form_id: "1742662310804161", formSpecialization: "performance_marketing", name: "Concurrent Diff", phone: "9895000022", service: "Performance Marketing", received_at: "2026-12-08T10:00:00.000Z" },
      { yieldDelayMs: 10 },
    ),
    diffIdEnv.processIncomingMetaLead(
      { meta_lead_id: "meta-race-B", form_id: "1742662310804162", formSpecialization: "personal_branding", name: "Concurrent Diff", phone: "9895000022", service: "Personal Branding", received_at: "2026-12-08T10:00:00.000Z" },
      { yieldDelayMs: 20 },
    ),
  ]);
  assert.equal(diffIdEnv.state.leads.length, 2, "Neither enquiry may be lost when two distinct meta_lead_ids race for one manual lead");
  assert.equal(d1.enriched, true);
  assert.equal(d2.status, 201);
  assert.equal(d2.lead.meta_lead_id, "meta-race-B");
  assert.equal(d2.lead.assigned_to, "pb-meera", "Second enquiry must route to its own form's Personal Branding pool");
}
console.log("PASS 6: Concurrent same-ID and different-ID races preserve exact dedupe and zero lost enquiries");

// 7. Frontend manual-lead duplicate warning, explicit override, and cancel
{
  const env = createEnrichmentTestEnv();
  env.seedManualLead({
    name: "Priya Thomas",
    phone: "9847123456",
    service: "RAP",
    status: "contacted",
    created_at: "2026-12-05T10:00:00.000Z",
  });

  // 7a. Same name + phone + compatible service within 7 days -> warning (not silently blocked)
  const warnRes = env.frontendSaveManualLead({
    name: "Priya Thomas",
    phone: "+91 98471 23456",
    service: "Performance Marketing",
  });
  assert.equal(warnRes.status, "duplicate_warning");
  assert.equal(warnRes.matches.length, 1);
  assert.equal(env.state.leads.length, 1, "Cancel leaves lead count unchanged");

  // 7b. Salesperson explicitly proceeds ("Create new lead anyway")
  const overrideRes = env.frontendSaveManualLead(
    { name: "Priya Thomas", phone: "+91 98471 23456", service: "Performance Marketing" },
    { allowDuplicate: true },
  );
  assert.equal(overrideRes.status, "saved");
  assert.equal(env.state.leads.length, 2);

  // 7c. Different service (PB) -> saved immediately without warning
  const diffSvcSave = env.frontendSaveManualLead({
    name: "Priya Thomas",
    phone: "9847123456",
    service: "Personal Branding",
  });
  assert.equal(diffSvcSave.status, "saved");
  assert.equal(env.state.leads.length, 3);

  // 7d. Older than 7 days -> saved immediately without warning
  const oldSave = env.frontendSaveManualLead(
    { name: "Priya Thomas", phone: "9847123456", service: "Performance Marketing" },
    { nowIso: "2027-01-15T10:00:00.000Z" },
  );
  assert.equal(oldSave.status, "saved");
  assert.equal(env.state.leads.length, 4);
}
console.log("PASS 7: Frontend duplicate warning, explicit override, cancel, different-service, and >7d creation verified");

// 8. Source invariants verifying webhook + frontend + PR #4/#5/#7 intact
{
  const webhookSrc = fs.readFileSync(path.join(repoRoot, "supabase/functions/meta-lead-webhook/index.ts"), "utf8");
  const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");

  assert.match(webhookSrc, /MANUAL_ENRICH_WINDOW_DAYS/, "Webhook supports configurable MANUAL_ENRICH_WINDOW_DAYS");
  assert.match(webhookSrc, /function normalizeCanonicalService\(/, "Webhook defines normalizeCanonicalService");
  assert.match(webhookSrc, /function areServicesCompatible\(/, "Webhook defines areServicesCompatible");
  assert.match(webhookSrc, /function isWithinEnrichmentWindow\(/, "Webhook defines isWithinEnrichmentWindow");
  assert.match(webhookSrc, /function appendMetaNotesSafely\(/, "Webhook defines idempotent appendMetaNotesSafely");
  assert.match(webhookSrc, /\.not\("status", "in", "\(converted,lost,unqualified\)"\)/, "Webhook excludes terminal statuses in query and conditional update");
  assert.doesNotMatch(webhookSrc, /The matching manual lead changed during import\. Please retry this Meta lead\./, "Webhook must fall through instead of failing with 409 on mid-flight claim");
  assert.match(webhookSrc, /function extractFromFieldContainers\(/, "PR #7 universal field ingestion preserved");
  assert.match(webhookSrc, /assign_next_salesperson/, "PR #7 specialization routing preserved");

  assert.match(appSrc, /function normalizeCanonicalService\(/, "Frontend defines normalizeCanonicalService");
  assert.match(appSrc, /function areServicesCompatible\(/, "Frontend defines areServicesCompatible");
  assert.match(appSrc, /Possible duplicate lead detected/, "Frontend renders reviewable duplicate warning");
  assert.match(appSrc, /Create new lead anyway/, "Frontend provides explicit override action");
  assert.match(webhookSrc, /function isMatchablePhone\(/, "Webhook defines country-aware isMatchablePhone");
  assert.match(webhookSrc, /MIN_STANDARD_PHONE_DIGITS = 10/, "Webhook enforces 10-digit standard phone minimum");
  assert.match(webhookSrc, /clean === "n\/a"[\s\S]*?clean === "none"/, "Webhook treats n/a and none as generic service placeholders");
  assert.match(appSrc, /function isMatchablePhone\(/, "Frontend defines country-aware isMatchablePhone");
  assert.match(appSrc, /MIN_STANDARD_PHONE_DIGITS = 10/, "Frontend enforces 10-digit standard phone minimum");
  assert.match(appSrc, /hasLinkedClient/, "PR #4 linked-client Converted restoration preserved");
}
console.log("PASS 8: Source invariants verified across webhook and frontend (PR #4, PR #5, PR #7 intact)");

// 9. Country-aware phone normalization & validation (+91, 0091, leading 0, international, bare 7-digit rejection)
{
  // Indian formats all normalize to identical 10-digit local form
  assert.equal(normalizeLeadPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeLeadPhone("0091 98765 43210"), "9876543210");
  assert.equal(normalizeLeadPhone("09876543210"), "9876543210");
  assert.equal(normalizeLeadPhone("9876543210"), "9876543210");
  assert.equal(isMatchablePhone("+91 98765 43210", normalizeLeadPhone("+91 98765 43210")), true);
  assert.equal(isMatchablePhone("0091 98765 43210", normalizeLeadPhone("0091 98765 43210")), true);
  assert.equal(isMatchablePhone("09876543210", normalizeLeadPhone("09876543210")), true);

  // Legitimate international numbers preserved and matchable
  assert.equal(normalizeLeadPhone("+971 50 123 4567"), "971501234567");
  assert.equal(normalizeLeadPhone("00971 50 123 4567"), "971501234567");
  assert.equal(normalizeLeadPhone("+1 (415) 555-0199"), "14155550199");
  assert.equal(normalizeLeadPhone("+65 8123 4567"), "6581234567");
  assert.equal(isMatchablePhone("+971 50 123 4567", normalizeLeadPhone("+971 50 123 4567")), true);
  assert.equal(isMatchablePhone("00971 50 123 4567", normalizeLeadPhone("00971 50 123 4567")), true);
  assert.equal(isMatchablePhone("+1 (415) 555-0199", normalizeLeadPhone("+1 (415) 555-0199")), true);
  assert.equal(isMatchablePhone("+299 123456", normalizeLeadPhone("+299 123456")), true, "Explicitly prefixed 9-digit international number allowed");

  // Bare 7-digit and unprefixed short partial numbers MUST be rejected
  assert.equal(isMatchablePhone("1234567", normalizeLeadPhone("1234567")), false, "Bare 7-digit number rejected");
  assert.equal(isMatchablePhone("+1234567", normalizeLeadPhone("+1234567")), false, "7-digit number rejected even with +");
  assert.equal(isMatchablePhone("12345678", normalizeLeadPhone("12345678")), false, "Bare 8-digit number without country prefix rejected");
  assert.equal(isMatchablePhone("1234567890123456", normalizeLeadPhone("1234567890123456")), false, "16-digit overflow rejected");

  // End-to-end enrichment: 0091 and leading-0 manual leads enrich cleanly, bare 7-digit does NOT enrich
  const env = createEnrichmentTestEnv();
  const indianZeroLead = env.seedManualLead({
    name: "Deepak Raj",
    phone: "09876543210",
    service: "N/A",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const resIndian = await env.processIncomingMetaLead({
    meta_lead_id: "meta-0091-1",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Deepak Raj",
    phone: "0091 98765 43210",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(resIndian.enriched, true, "0091 incoming must enrich leading-zero Indian manual lead");
  assert.equal(indianZeroLead.service, "Performance Marketing", "'N/A' placeholder upgraded to specific incoming service");

  const noneLead = env.seedManualLead({
    name: "Meera Nair",
    phone: "+91 98765 11111",
    service: "None",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const resNone = await env.processIncomingMetaLead({
    meta_lead_id: "meta-none-1",
    form_id: "1742662310804162",
    formSpecialization: "personal_branding",
    name: "Meera Nair",
    phone: "9876511111",
    service: "Personal Branding",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(resNone.enriched, true, "'None' placeholder service matches within window");
  assert.equal(noneLead.service, "Personal Branding", "'None' placeholder upgraded to specific incoming service");

  env.seedManualLead({
    name: "Short Phone",
    phone: "1234567",
    service: "RAP",
    created_at: "2026-12-07T10:00:00.000Z",
  });
  const resShort = await env.processIncomingMetaLead({
    meta_lead_id: "meta-short-7",
    form_id: "1742662310804161",
    formSpecialization: "performance_marketing",
    name: "Short Phone",
    phone: "1234567",
    service: "Performance Marketing",
    received_at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal(resShort.status, 201);
  assert.equal(resShort.enriched, false, "Bare 7-digit phone must never qualify for manual enrichment");
}
console.log("PASS 9: Country-aware phone normalization (+91, 0091, leading 0, intl, bare 7-digit rejection) & n/a/none placeholders verified");

console.log("\nALL SAFE MANUAL-LEAD ENRICHMENT TESTS PASSED SUCCESSFULLY (9/9 groups).\n");
