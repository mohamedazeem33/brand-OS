// ============================================================================
// Lead Details Centred Modal & Inline Status Dropdown Test Suite
//
// Directly transpiles and executes src/lib/leadStatusActions.ts via esbuild
// and verifies LeadsView, App.tsx, and leads.css invariants.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const statusActionsTs = fs.readFileSync(path.join(repoRoot, "src/lib/leadStatusActions.ts"), "utf8");
const { code: compiledJs } = await transform(statusActionsTs, { loader: "ts", format: "esm", target: "esnext" });
const statusActions = await import(`data:text/javascript;base64,${Buffer.from(compiledJs, "utf8").toString("base64")}`);

const {
  INLINE_LEAD_STATUS_OPTIONS,
  isAllowedInlineLeadStatus,
  executeInlineLeadStatusUpdate,
} = statusActions;

const appSource = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
const leadsViewSource = fs.readFileSync(path.join(repoRoot, "src/components/leads/LeadsView.tsx"), "utf8");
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

console.log("\nLead Details Modal & Inline Status Dropdown Tests\n");

await test("1. Clicking a status pill stops propagation so Lead Details does not open", () => {
  assert.match(leadsViewSource, /<td onClick=\{\(event\) => onUpdateStatus && event\.stopPropagation\(\)\}>/);
  assert.match(leadsViewSource, /handleOpenStatusMenu[\s\S]*?event\.stopPropagation\(\)/);
  assert.match(leadsViewSource, /handleSelectInlineStatus[\s\S]*?event\.stopPropagation\(\)/);
  assert.match(leadsViewSource, /className="crm-leads-status-menu"[\s\S]*?onClick=\{\(event\) => event\.stopPropagation\(\)\}/);
});

await test("2. Ordinary status updates change ONLY the status field and never touch other fields", async () => {
  const lead = {
    id: "lead-101",
    status: "new",
    assigned_to: "sales-1",
    source: "Meta Ads",
    meta_lead_id: "meta-999",
    notes: "Existing notes",
  };

  for (const nextStatus of ["contacted", "follow_up", "lost"]) {
    const dbCalls = [];
    let reloads = 0;
    let convertTriggered = false;

    const result = await executeInlineLeadStatusUpdate({
      lead,
      nextStatus,
      hasLinkedClient: false,
      updateLeadStatusInDb: async (leadId, patch) => {
        dbCalls.push({ leadId, patch });
      },
      reloadData: async () => {
        reloads++;
      },
      onRequireConversion: () => {
        convertTriggered = true;
      },
    });

    assert.equal(result.status, "updated");
    assert.equal(dbCalls.length, 1);
    assert.equal(dbCalls[0].leadId, "lead-101");
    assert.deepEqual(Object.keys(dbCalls[0].patch), ["status"]);
    assert.deepEqual(dbCalls[0].patch, { status: nextStatus });
    assert.equal(reloads, 1);
    assert.equal(convertTriggered, false);
  }
});

await test("3. Successful updates refresh data without opening Lead Details, and same-status is a noop", async () => {
  let dbCalls = 0;
  let reloads = 0;

  const noopRes = await executeInlineLeadStatusUpdate({
    lead: { id: "lead-1", status: "contacted" },
    nextStatus: "contacted",
    hasLinkedClient: false,
    updateLeadStatusInDb: async () => { dbCalls++; },
    reloadData: async () => { reloads++; },
    onRequireConversion: () => {},
  });

  assert.equal(noopRes.status, "noop");
  assert.equal(dbCalls, 0);
  assert.equal(reloads, 0);

  // App.tsx updateLeadStatus calls loadData and does NOT call setSelectedLead on ordinary updates
  assert.match(appSource, /const updateLeadStatus = async \(lead: Lead, nextStatus: InlineLeadStatus\)/);
  assert.match(appSource, /reloadData:\s*loadData/);
});

await test("4. Failed updates throw an error, do not reload, and LeadsView surfaces the error alert", async () => {
  let reloads = 0;

  await assert.rejects(
    () =>
      executeInlineLeadStatusUpdate({
        lead: { id: "lead-err", status: "new" },
        nextStatus: "contacted",
        hasLinkedClient: false,
        updateLeadStatusInDb: async () => {
          throw new Error("Something went wrong. Please try again.");
        },
        reloadData: async () => {
          reloads++;
        },
        onRequireConversion: () => {},
      }),
    /Something went wrong/,
  );

  assert.equal(reloads, 0, "Failed update must not falsely reload or report success");
  assert.match(leadsViewSource, /setStatusError\(/);
  assert.match(leadsViewSource, /className="crm-leads-inline-error" role="alert"/);
});

await test("5. Converted without a linked client invokes the existing conversion flow instead of direct DB write", async () => {
  let dbCalls = 0;
  let reloads = 0;
  const convertTargets = [];

  const result = await executeInlineLeadStatusUpdate({
    lead: { id: "lead-unconverted", status: "contacted" },
    nextStatus: "converted",
    hasLinkedClient: false,
    updateLeadStatusInDb: async () => { dbCalls++; },
    reloadData: async () => { reloads++; },
    onRequireConversion: (target) => { convertTargets.push(target); },
  });

  assert.equal(result.status, "requires_conversion");
  assert.equal(dbCalls, 0, "Must never directly set status='converted' when no client is linked");
  assert.equal(reloads, 0);
  assert.equal(convertTargets.length, 1);
  assert.equal(convertTargets[0].id, "lead-unconverted");

  // Verify App.tsx opens LeadDetail in convert confirmation mode reusing convertLead
  assert.match(appSource, /onRequireConversion:\s*\(targetLead\)\s*=>\s*\{[\s\S]*?setStartConvertOnOpen\(true\);[\s\S]*?setSelectedLead\(targetLead\);/);
  assert.match(appSource, /initialConvertPrompt=\{startConvertOnOpen\}/);
});

await test("6. Converted with an existing linked client restores status idempotently without creating a duplicate client", async () => {
  const dbCalls = [];
  let reloads = 0;
  let convertPromptOpened = false;

  const result = await executeInlineLeadStatusUpdate({
    lead: { id: "lead-linked", status: "contacted" },
    nextStatus: "converted",
    hasLinkedClient: true,
    updateLeadStatusInDb: async (leadId, patch) => { dbCalls.push({ leadId, patch }); },
    reloadData: async () => { reloads++; },
    onRequireConversion: () => { convertPromptOpened = true; },
  });

  assert.equal(result.status, "updated");
  assert.equal(convertPromptOpened, false);
  assert.equal(dbCalls.length, 1);
  assert.deepEqual(dbCalls[0], { leadId: "lead-linked", patch: { status: "converted" } });
  assert.equal(reloads, 1);
});

await test("7. Unqualified is unavailable in the inline dropdown and rejected defensively", async () => {
  assert.deepEqual(INLINE_LEAD_STATUS_OPTIONS, ["new", "contacted", "follow_up", "converted", "lost"]);
  assert.equal(isAllowedInlineLeadStatus("unqualified"), false);

  await assert.rejects(
    () =>
      executeInlineLeadStatusUpdate({
        lead: { id: "lead-1", status: "new" },
        nextStatus: "unqualified",
        hasLinkedClient: false,
        updateLeadStatusInDb: async () => {},
        reloadData: async () => {},
        onRequireConversion: () => {},
      }),
    /cannot be set from the inline dropdown/,
  );
});

await test("8. Admin and salesperson permissions remain intact", () => {
  // Non-admin leads query still scoped to assigned_to === profile.id
  assert.match(appSource, /supabase\.from\('leads'\)\.select\('\*'\)\.eq\('assigned_to', profile\.id\)/);
  // Admin-only delete in LeadDetail preserved
  assert.match(appSource, /onDelete=\{isAdmin \? deleteLead : undefined\}/);
  // Admin-only assignee dropdown in LeadEditor preserved
  assert.match(appSource, /profile\.role === 'admin' \? \([\s\S]*?update\('assigned_to'/);
  // Admin-only owner filter in LeadsView preserved
  assert.match(leadsViewSource, /\{isAdmin && \([\s\S]*?crm-leads-owner-select/);
});

await test("9. Lead modal opens centred, responsive, and leaves shared .lead-drawer untouched", () => {
  assert.match(appSource, /className="crm-lead-modal-backdrop"/);
  assert.match(appSource, /className="crm-lead-modal" role="dialog" aria-modal="true"/);

  assert.match(leadsCss, /\.crm-lead-modal-backdrop\s*\{[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/);
  assert.match(leadsCss, /\.crm-lead-modal\s*\{[\s\S]*?width:\s*min\(100%,\s*720px\);[\s\S]*?max-height:\s*90vh;[\s\S]*?overflow-y:\s*auto;/);
  assert.match(leadsCss, /@media \(max-width:\s*680px\)[\s\S]*?\.crm-lead-modal\s*\{/);

  // Inline dropdown uses viewport-aware fixed positioning and flip logic
  assert.match(leadsCss, /\.crm-leads-status-menu\s*\{[\s\S]*?position:\s*fixed;/);
  assert.match(leadsViewSource, /const openUpward = spaceBelow < estimatedMenuHeight && rect\.top > estimatedMenuHeight;/);
});

await test("10. Existing call, follow-up, duplicate, delete, and conversion workflows remain intact", () => {
  assert.match(appSource, /Log Call \(Contacted\)/);
  assert.match(appSource, /Lead Called Back/);
  assert.match(appSource, /<CallWorkflowModal/);
  assert.match(appSource, /followup-active-card/);
  assert.match(appSource, /Possible duplicate lead detected/);
  assert.match(appSource, /Create new lead anyway/);
  assert.match(appSource, /Delete this lead\?/);
  assert.match(appSource, /Convert this lead to a client\?/);
  assert.match(appSource, /Complete client details/);
  assert.match(appSource, /Call History & Interactions/);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
