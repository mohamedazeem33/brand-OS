// ============================================================================
// Meta Form Responses vs. Editable Internal Notes Separation Test Suite
//
// Directly transpiles and tests src/lib/metaFormResponses.ts, plus verifies
// migration SQL immutability/safety, meta-lead-webhook separation, manual-lead
// enrichment note preservation, legacy lead compatibility, and LeadEditor UI.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const helperTs = fs.readFileSync(path.join(repoRoot, "src/lib/metaFormResponses.ts"), "utf8");
const { code: compiledJs } = await transform(helperTs, { loader: "ts", format: "esm", target: "esnext" });
const helperMod = await import(`data:text/javascript;base64,${Buffer.from(compiledJs, "utf8").toString("base64")}`);

const {
  normalizeMetaFormResponses,
  resolveLeadMetaResponses,
  reconstructLegacyNotes,
} = helperMod;

const migrationSql = fs.readFileSync(
  path.join(repoRoot, "supabase/migrations/20261210120000_separate_meta_form_responses.sql"),
  "utf8",
);
const webhookSrc = fs.readFileSync(
  path.join(repoRoot, "supabase/functions/meta-lead-webhook/index.ts"),
  "utf8",
);
const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
const leadsCss = fs.readFileSync(path.join(repoRoot, "src/styles/leads.css"), "utf8");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
    failed++;
  }
}

console.log("\nMeta Form Responses & Internal Notes Separation Tests\n");

await test("1. Additive migration adds nullable JSONB without touching or backfilling existing leads.notes", () => {
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS meta_form_responses jsonb DEFAULT NULL;/);
  assert.doesNotMatch(migrationSql, /UPDATE\s+public\.leads/i, "Migration must never backfill or mutate existing leads.notes");
  assert.doesNotMatch(migrationSql, /DELETE\s+FROM\s+public\.leads/i);
  assert.doesNotMatch(migrationSql, /DROP\s+COLUMN/i);
});

await test("2. Migration trigger blocks authenticated users from modifying/forging meta_form_responses while allowing service_role", () => {
  // UPDATE protection inside protect_lead_ownership()
  assert.match(
    migrationSql,
    /IF auth\.role\(\) IS DISTINCT FROM 'service_role'[\s\S]*?AND NEW\.meta_form_responses IS DISTINCT FROM OLD\.meta_form_responses THEN[\s\S]*?RAISE EXCEPTION/,
  );
  // Preserves Meta source lock and non-admin restrictions
  assert.match(migrationSql, /OLD\.meta_lead_id IS NOT NULL AND NEW\.source IS DISTINCT FROM OLD\.source/);
  assert.match(migrationSql, /NEW\.assigned_to IS DISTINCT FROM OLD\.assigned_to/);
  // INSERT protection prevents authenticated clients from forging Meta responses
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.protect_lead_meta_responses_on_insert\(\)/);
  assert.match(migrationSql, /BEFORE INSERT ON public\.leads/);
});

await test("3. normalizeMetaFormResponses preserves original labels, multi-select answers, and long text", () => {
  const longText = "We are scaling our D2C skincare brand across India and need full-funnel Meta + Google performance campaigns starting next month.";
  const normalized = normalizeMetaFormResponses({
    version: 1,
    form_id: "1742662310804161",
    form_name: "Performance Marketing Q4",
    specialization_pool: "Performance Marketing",
    campaign_name: "RAP_Scale_Nov",
    responses: [
      { label: "Investment readiness (₹40,000+)", values: ["Yes, ready now"] },
      { label: "Services interested in", values: ["Meta Ads", "Creative Strategy", "Landing Pages"] },
      { label: "Tell us about your business", values: [longText] },
      { label: "Empty question", values: ["   "] },
    ],
  });

  assert.ok(normalized);
  assert.equal(normalized.form_name, "Performance Marketing Q4");
  assert.equal(normalized.form_id, "1742662310804161");
  assert.equal(normalized.responses.length, 3);
  assert.deepEqual(normalized.responses[0], {
    label: "Investment readiness (₹40,000+)",
    values: ["Yes, ready now"],
  });
  assert.deepEqual(normalized.responses[1], {
    label: "Services interested in",
    values: ["Meta Ads", "Creative Strategy", "Landing Pages"],
  });
  assert.deepEqual(normalized.responses[2], {
    label: "Tell us about your business",
    values: [longText],
  });
});

await test("4. normalizeMetaFormResponses returns null for manual leads and legacy leads without structured data", () => {
  assert.equal(normalizeMetaFormResponses(null), null);
  assert.equal(normalizeMetaFormResponses(undefined), null);
  assert.equal(normalizeMetaFormResponses(""), null);
  assert.equal(normalizeMetaFormResponses({ responses: [] }), null);
  assert.equal(normalizeMetaFormResponses([]), null);
});

await test("5. Webhook stores structured Meta responses in meta_form_responses and keeps notes clean on new Meta leads", () => {
  assert.match(webhookSrc, /const metaFormResponses: Record<string, unknown> = \{[\s\S]*?responses: structuredMetaResponses,/);
  assert.match(
    webhookSrc,
    /const insertPayload = \{[\s\S]*?notes: explicitJobNotes,[\s\S]*?meta_form_responses: metaFormResponses,/,
  );
  // Ensure Meta form answers are no longer concatenated into insertPayload.notes
  assert.doesNotMatch(webhookSrc, /const compiledNotes =/);
});

await test("6. Webhook 7-day manual-lead enrichment attaches meta_form_responses without overwriting salesperson notes", () => {
  assert.match(
    webhookSrc,
    /const updatePayload: Record<string, unknown> = \{[\s\S]*?meta_lead_id: job\.leadgen_id,[\s\S]*?source: "Meta Ads",[\s\S]*?meta_form_responses: metaFormResponses,[\s\S]*?\};[\s\S]*?if \(explicitJobNotes\) \{[\s\S]*?updatePayload\.notes = appendMetaNotesSafely\(manualLead\.notes, explicitJobNotes\);/,
  );
});

await test("7. LeadForm omits meta_form_responses and LeadEditor uses resolveLeadMetaResponses + reconstructLegacyNotes", () => {
  assert.match(appSrc, /type LeadForm = Omit<Lead,[\s\S]*?'meta_form_responses'/);
  assert.match(appSrc, /resolveLeadMetaResponses\(lead\)/);
  assert.match(appSrc, /reconstructLegacyNotes\(form\.notes, legacyMetaExtraction\)/);
  assert.match(appSrc, /\{metaResponses && \([\s\S]*?className="crm-meta-responses-card"/);
  assert.match(appSrc, /Meta Lead Form Responses/);
  assert.match(appSrc, /Read-only/);
  // Internal Notes timeline (detail mode) and initial note textarea (create mode) remain separate from Meta responses
  assert.match(appSrc, /<LeadNotesTimeline[\s\S]*?legacyEditableNotes=\{initial\.notes\}/);
  assert.match(appSrc, /<label className="notes-field">[\s\S]*?Initial internal note \(optional\)[\s\S]*?<textarea[\s\S]*?value=\{form\.notes\}/);
});

await test("8. Meta responses card styles are strictly scoped under .crm-lead-modal", () => {
  assert.match(leadsCss, /\.crm-lead-modal \.crm-meta-responses-card/);
  assert.match(leadsCss, /\.crm-lead-modal \.crm-meta-response-chips/);
  assert.match(leadsCss, /\.crm-lead-modal \.crm-meta-readonly-badge/);
});

await test("9. Exact legacy headers extract Meta responses and metadata cleanly into read-only card", () => {
  const legacyNotes = [
    "--- Form Responses ---",
    "Investment readiness (₹40,000+): Yes, ₹40,000+ ready",
    "Services needed: Meta Ads, Creative Strategy",
    "City: Kochi",
    "",
    "--- Meta Form Data ---",
    "Form: Performance Marketing Q4",
    "Form ID: 1742662310804161",
    "Page ID: 123456789",
    "Specialization Pool: Performance Marketing",
    "Campaign: RAP_Scale_Nov",
  ].join("\n");

  const resolved = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-lead-1",
    meta_form_responses: null,
    notes: legacyNotes,
  });

  assert.equal(resolved.source, "legacy");
  assert.equal(resolved.ambiguous, false);
  assert.equal(resolved.editableNotes, "");
  assert.ok(resolved.metaResponses);
  assert.equal(resolved.metaResponses.form_name, "Performance Marketing Q4");
  assert.equal(resolved.metaResponses.form_id, "1742662310804161");
  assert.equal(resolved.metaResponses.specialization_pool, "Performance Marketing");
  assert.equal(resolved.metaResponses.campaign_name, "RAP_Scale_Nov");
  assert.equal(resolved.metaResponses.responses.length, 3);
  assert.deepEqual(resolved.metaResponses.responses[0], {
    label: "Investment readiness (₹40,000+)",
    values: ["Yes, ₹40,000+ ready"],
  });
  assert.equal(resolved.legacyExtraction.rawBlock, legacyNotes);
});

await test("10. Legacy notes BEFORE and AFTER the Meta block are both preserved in editable Internal Notes", () => {
  const rawBlock = [
    "--- Form Responses ---",
    "Industry: D2C Apparel",
    "",
    "--- Meta Form Data ---",
    "Form ID: 1742662310804161",
  ].join("\n");
  const fullNotes = `Spoke on Excel import; warm lead.\n\n${rawBlock}\n\nFollow-up note added after block.`;

  const resolved = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-lead-2",
    notes: fullNotes,
  });

  assert.equal(resolved.source, "legacy");
  assert.equal(
    resolved.editableNotes,
    "Spoke on Excel import; warm lead.\n\nFollow-up note added after block.",
  );
  assert.equal(resolved.legacyExtraction.rawBlock, rawBlock);

  // Unchanged save returns exact original string byte-for-byte
  const noopSaved = reconstructLegacyNotes(resolved.editableNotes, resolved.legacyExtraction);
  assert.equal(noopSaved, fullNotes);
});

await test("11. Save -> reopen -> save cycles preserve verbatim Meta block without duplication or data loss", () => {
  const rawBlock = [
    "--- Form Responses ---",
    "Expected starting timeline: Immediately",
    "City: Bangalore",
    "",
    "--- Meta Form Data ---",
    "Form: RAP Form",
    "Form ID: 1637296224563893",
  ].join("\n");

  // Open 1
  const open1 = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-lead-3",
    notes: rawBlock,
  });
  assert.equal(open1.editableNotes, "");

  // Save 1: salesperson adds first note
  const saved1 = reconstructLegacyNotes("Called client; requested proposal.", open1.legacyExtraction);
  assert.equal(saved1, `Called client; requested proposal.\n\n${rawBlock}`);

  // Open 2 (reopen after save)
  const open2 = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-lead-3",
    notes: saved1,
  });
  assert.equal(open2.source, "legacy");
  assert.equal(open2.editableNotes, "Called client; requested proposal.");
  assert.equal(open2.legacyExtraction.rawBlock, rawBlock);

  // Save 2: salesperson updates note
  const saved2 = reconstructLegacyNotes(
    "Called client; requested proposal.\nSent deck on WhatsApp.",
    open2.legacyExtraction,
  );
  assert.equal(
    saved2,
    `Called client; requested proposal.\nSent deck on WhatsApp.\n\n${rawBlock}`,
  );
  // Count exact header occurrences -> strictly 1 each (zero duplication)
  assert.equal(saved2.split("--- Form Responses ---").length - 1, 1);
  assert.equal(saved2.split("--- Meta Form Data ---").length - 1, 1);

  // Save 3: salesperson clears their own note -> Meta block is STILL preserved verbatim
  const saved3 = reconstructLegacyNotes("   ", open2.legacyExtraction);
  assert.equal(saved3, rawBlock);
});

await test("12. Non-Meta leads and similar non-exact headers are never split", () => {
  const exactBlock = "--- Form Responses ---\nCity: Kochi\n\n--- Meta Form Data ---\nForm ID: 123";

  // Non-Meta lead (Referral, no meta_lead_id) -> never split
  const referralRes = resolveLeadMetaResponses({
    source: "Referral",
    meta_lead_id: null,
    notes: exactBlock,
  });
  assert.equal(referralRes.source, "none");
  assert.equal(referralRes.metaResponses, null);
  assert.equal(referralRes.editableNotes, exactBlock);

  // Similar / fuzzy headers on Meta lead -> never split
  const fuzzyNotes = "Form Responses:\nCity: Kochi\n-- Meta Form Data --\nForm ID: 123";
  const fuzzyRes = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-4",
    notes: fuzzyNotes,
  });
  assert.equal(fuzzyRes.source, "none");
  assert.equal(fuzzyRes.metaResponses, null);
  assert.equal(fuzzyRes.editableNotes, fuzzyNotes);
});

await test("13. Malformed or ambiguous legacy blocks remain fully editable and are flagged ambiguous", () => {
  const cases = [
    // Duplicate headers
    "--- Form Responses ---\nCity: A\n\n--- Form Responses ---\nCity: B",
    // Reversed header order
    "--- Meta Form Data ---\nForm ID: 123\n\n--- Form Responses ---\nCity: Kochi",
    // Empty Form Responses section
    "--- Form Responses ---\n\n--- Meta Form Data ---\nForm ID: 123",
    // Malformed line without colon inside Form Responses
    "--- Form Responses ---\nJust random prose without colon",
    // Unknown key inside Meta Form Data
    "--- Meta Form Data ---\nRandom Sales Note: Not a meta key",
  ];

  for (const notes of cases) {
    const res = resolveLeadMetaResponses({
      source: "Meta Ads",
      meta_lead_id: "meta-ambig",
      notes,
    });
    assert.equal(res.source, "none");
    assert.equal(res.ambiguous, true);
    assert.equal(res.metaResponses, null);
    assert.equal(res.editableNotes, notes);
    assert.equal(res.legacyExtraction, null);
  }
});

await test("14. Structured meta_form_responses takes strict precedence over legacy notes extraction", () => {
  const structuredData = {
    version: 1,
    form_id: "1742662310804161",
    form_name: "Structured Form",
    responses: [{ label: "Budget", values: ["₹50,000+"] }],
  };
  const notesWithLegacyText = "Sales note\n\n--- Form Responses ---\nOld: Ignored";

  const resolved = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-struct",
    meta_form_responses: structuredData,
    notes: notesWithLegacyText,
  });

  assert.equal(resolved.source, "structured");
  assert.equal(resolved.legacyExtraction, null);
  assert.equal(resolved.editableNotes, notesWithLegacyText);
  assert.equal(resolved.metaResponses.form_name, "Structured Form");
  assert.deepEqual(resolved.metaResponses.responses, [{ label: "Budget", values: ["₹50,000+"] }]);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
