// ============================================================================
// Call Workflow Modal & Stale Internal Notes Sync Test Suite
//
// Directly transpiles and executes production helpers from
// src/lib/metaFormResponses.ts and src/components/leads/CallWorkflowModal.tsx
// plus verifies modal, notes-sync, and CSS scoping invariants.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const metaHelperTs = fs.readFileSync(path.join(repoRoot, "src/lib/metaFormResponses.ts"), "utf8");
const { code: compiledMetaJs } = await transform(metaHelperTs, { loader: "ts", format: "esm", target: "esnext" });
const metaHelper = await import(`data:text/javascript;base64,${Buffer.from(compiledMetaJs, "utf8").toString("base64")}`);

const {
  resolveLeadMetaResponses,
  reconstructLegacyNotes,
  mergeSyncedEditableNotes,
} = metaHelper;

const callModalSrc = fs.readFileSync(path.join(repoRoot, "src/components/leads/CallWorkflowModal.tsx"), "utf8");
const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
const leadsCss = fs.readFileSync(path.join(repoRoot, "src/styles/leads.css"), "utf8");

// Extract and run the real computeAutoRetrySchedule function from CallWorkflowModal.tsx
const fnMatch = callModalSrc.match(/export function computeAutoRetrySchedule[\s\S]*?\n\}/);
assert.ok(fnMatch, "computeAutoRetrySchedule must be exported from CallWorkflowModal.tsx");
const { code: compiledRetryJs } = await transform(fnMatch[0], { loader: "ts", format: "esm", target: "esnext" });
const { computeAutoRetrySchedule } = await import(
  `data:text/javascript;base64,${Buffer.from(compiledRetryJs, "utf8").toString("base64")}`
);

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

console.log("\nCall Workflow Modal & Stale Internal Notes Sync Tests\n");

await test("1. Automatic retry schedule uses +3 hours for Attempt #1 and +24 hours for Attempt #2+", () => {
  const fixedNow = new Date("2026-12-10T10:00:00.000Z");

  const first = computeAutoRetrySchedule(1, fixedNow);
  assert.equal(first.scheduledDate.getTime() - fixedNow.getTime(), 3 * 60 * 60 * 1000);
  assert.match(first.label, /First Outgoing Attempt — Automatic retry in 3 hours/);

  const second = computeAutoRetrySchedule(2, fixedNow);
  assert.equal(second.scheduledDate.getTime() - fixedNow.getTime(), 24 * 60 * 60 * 1000);
  assert.match(second.label, /Outgoing Attempt #2 — Automatic retry tomorrow/);

  const fourth = computeAutoRetrySchedule(4, fixedNow);
  assert.equal(fourth.scheduledDate.getTime() - fixedNow.getTime(), 24 * 60 * 60 * 1000);
  assert.match(fourth.label, /Outgoing Attempt #4 — Automatic retry tomorrow/);
});

await test("2. Stale Internal Notes sync adopts newly logged call note when textarea was unmodified", () => {
  const prevBaseline = "Initial manual note";
  const nextPersisted = "Initial manual note\n[12:30] Outgoing Attempt #1: Full Ring. Auto-retry scheduled for Today at 03:30 pm.";

  const synced = mergeSyncedEditableNotes(prevBaseline, prevBaseline, nextPersisted);
  assert.equal(synced, nextPersisted);
});

await test("3. Stale Internal Notes sync preserves unsaved salesperson draft AND appends newly logged call note", () => {
  const prevBaseline = "Initial manual note";
  const unsavedDraft = "Initial manual note\nClient prefers WhatsApp follow-up after 5pm.";
  const callLine = "[12:30] Outgoing Attempt #1: Attended · Qualified. Response: Interested in RAP.";
  const nextPersisted = `${prevBaseline}\n${callLine}`;

  const synced = mergeSyncedEditableNotes(unsavedDraft, prevBaseline, nextPersisted);
  assert.ok(synced.includes("Client prefers WhatsApp follow-up after 5pm."), "Unsaved draft must be preserved");
  assert.ok(synced.includes(callLine), "Newly persisted call log entry must be preserved");

  // Re-running merge with same call note must not duplicate it
  const syncedAgain = mergeSyncedEditableNotes(synced, nextPersisted, nextPersisted);
  assert.equal(syncedAgain, synced);
  assert.equal(syncedAgain.split(callLine).length - 1, 1);
});

await test("4. Legacy Meta block + call logged + LeadEditor save preserves Meta block verbatim with zero duplication", () => {
  const rawMetaBlock = [
    "--- Form Responses ---",
    "Investment readiness (₹40,000+): Yes",
    "City: Kochi",
    "",
    "--- Meta Form Data ---",
    "Form: RAP Form",
    "Form ID: 1742662310804161",
  ].join("\n");

  const initialLeadNotes = `Excel import note\n\n${rawMetaBlock}`;

  // Step 1: Open LeadDetail
  const open1 = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-call-1",
    notes: initialLeadNotes,
  });
  assert.equal(open1.editableNotes, "Excel import note");

  // Step 2: Salesperson types an unsaved draft in Internal Notes
  const unsavedDraft = "Excel import note\nDecision maker is the founder.";

  // Step 3: Salesperson logs a call (CallWorkflowModal appends to lead.notes)
  const callEntry = "[14:10] Incoming Callback: Attended · Qualified. Response: Ready to start Monday.";
  const notesAfterCallSave = `${initialLeadNotes}\n${callEntry}`;

  // Step 4: LeadDetail recomputes notesResolution from updatedLead
  const openAfterCall = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-call-1",
    notes: notesAfterCallSave,
  });
  assert.equal(openAfterCall.source, "legacy");
  assert.equal(openAfterCall.legacyExtraction.rawBlock, rawMetaBlock);

  // Step 5: LeadEditor merges unsavedDraft with openAfterCall.editableNotes
  const mergedDraft = mergeSyncedEditableNotes(
    unsavedDraft,
    open1.editableNotes,
    openAfterCall.editableNotes,
  );
  assert.ok(mergedDraft.includes("Decision maker is the founder."));
  assert.ok(mergedDraft.includes(callEntry));

  // Step 6: Salesperson clicks Save changes in LeadEditor -> reconstructLegacyNotes
  const finalSavedNotes = reconstructLegacyNotes(mergedDraft, openAfterCall.legacyExtraction);
  assert.ok(finalSavedNotes.includes("Decision maker is the founder."));
  assert.ok(finalSavedNotes.includes(callEntry));
  assert.ok(finalSavedNotes.includes(rawMetaBlock));
  assert.equal(finalSavedNotes.split("--- Form Responses ---").length - 1, 1);
  assert.equal(finalSavedNotes.split("--- Meta Form Data ---").length - 1, 1);
  assert.equal(finalSavedNotes.split(callEntry).length - 1, 1);

  // Step 7: Reopen saved lead -> cleanly separated again
  const reopen = resolveLeadMetaResponses({
    source: "Meta Ads",
    meta_lead_id: "meta-call-1",
    notes: finalSavedNotes,
  });
  assert.equal(reopen.source, "legacy");
  assert.equal(reopen.legacyExtraction.rawBlock, rawMetaBlock);
  assert.ok(reopen.editableNotes.includes("Decision maker is the founder."));
  assert.ok(reopen.editableNotes.includes(callEntry));
});

await test("5. Outgoing and Incoming modal modes, conditional steps, and attempt numbering preserved", () => {
  // Attempt numbering: outgoing increments, incoming stays null
  assert.match(callModalSrc, /existingLogs\.filter\(\(l\) => l\.interaction_type === 'outgoing'\)\.length/);
  assert.match(callModalSrc, /const attemptNumber = mode === 'outgoing' \? outgoingAttemptsCount \+ 1 : null;/);
  // Incoming skips Step 1 and renders info banner
  assert.match(callModalSrc, /useState<boolean \| null>\(mode === 'incoming' \? true : null\)/);
  assert.match(callModalSrc, /mode === 'incoming' && \([\s\S]*?Customer Called You Back/);
  // Outgoing renders Step 1 + Signal Problem / Full Ring
  assert.match(callModalSrc, /mode === 'outgoing' && \([\s\S]*?Call Attended[\s\S]*?Call Not Attended/);
  assert.match(callModalSrc, /Signal Problem[\s\S]*?Full Ring/);
  // Header displays lead name and phone
  assert.match(callModalSrc, /<strong>\{lead\.name\}<\/strong>[\s\S]*?<span>\{lead\.phone\}<\/span>/);
});

await test("6. Qualified validation, Unqualified metadata, and pending follow-up superseding/cancellation preserved", () => {
  // Qualified requires response notes and follow-up date (min today) + time
  assert.match(callModalSrc, /if \(!responseNotes\.trim\(\)\) \{[\s\S]*?setError\(/);
  assert.match(callModalSrc, /min=\{getLocalTodayDate\(\)\}/);
  // Unqualified sets full metadata and clears follow-up fields
  assert.match(callModalSrc, /status: 'unqualified'[\s\S]*?qualification_status: 'unqualified'[\s\S]*?unqualified_reason: unqualifiedReason[\s\S]*?unqualified_by: profile\.id[\s\S]*?next_follow_up_at: null[\s\S]*?follow_up_date: null/);
  // saveCallLog supersedes or cancels pending follow-ups
  assert.match(appSrc, /const newFollowUpStatus = logPayload\.qualification_result === 'unqualified' \? 'cancelled' : 'superseded';/);
});

await test("7. Escape-to-close and backdrop close never fire while saving, and failed call save does not alter form", () => {
  assert.match(callModalSrc, /if \(event\.key === 'Escape' && !saving\) \{[\s\S]*?onClose\(\);/);
  assert.match(callModalSrc, /if \(e\.target === e\.currentTarget && !saving\) onClose\(\);/);
  assert.match(callModalSrc, /className="crm-call-modal-close"[\s\S]*?disabled=\{saving\}/);
  // LeadEditor syncs status/follow-up only AFTER await onSaveCallLog resolves (throws on failure)
  assert.match(appSrc, /await onSaveCallLog\(logPayload, leadUpdates\);[\s\S]*?setForm\(\(current\) =>/);
  assert.match(appSrc, /mergeSyncedEditableNotes\(current\.notes, prevBaseline, initial\.notes\)/);
});

await test("8. Scoped .crm-call-modal-* CSS stacks above Lead modal and adapts on mobile", () => {
  assert.match(leadsCss, /\.crm-call-modal-backdrop\s*\{[\s\S]*?z-index:\s*60;/);
  assert.match(leadsCss, /\.crm-call-modal-badge\.outgoing/);
  assert.match(leadsCss, /\.crm-call-modal-badge\.incoming/);
  assert.match(leadsCss, /\.crm-call-modal-choice\.tone-red\.selected/);
  assert.match(leadsCss, /@media \(max-width:\s*520px\)[\s\S]*?\.crm-call-modal-datetime-grid\s*\{[\s\S]*?grid-template-columns:\s*1fr;/);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
