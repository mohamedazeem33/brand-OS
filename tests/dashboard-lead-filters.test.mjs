// ============================================================================
// Dashboard & Leads Quick-Filter Test Suite
//
// Transpiles and imports the actual src/lib/leadFilters.ts module via esbuild
// so tests execute real production code, and verifies Dashboard / LeadsPage
// wiring in src/App.tsx.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// Load the real src/lib/leadFilters.ts module directly
const leadFiltersTs = fs.readFileSync(path.join(repoRoot, "src/lib/leadFilters.ts"), "utf8");
const { code: compiledJs } = await transform(leadFiltersTs, { loader: "ts", format: "esm", target: "esnext" });
const leadFilters = await import(`data:text/javascript;base64,${Buffer.from(compiledJs, "utf8").toString("base64")}`);

const {
  isNewUncontactedLead,
  isDashboardActiveLead,
  isActiveQuickFilterLead,
  matchesLeadQuickFilter,
  computeLeadQuickFilterCounts,
  countDashboardActiveLeads,
} = leadFilters;

const appSource = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");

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

function daysAgoIso(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function makeLead(overrides = {}) {
  return {
    id: overrides.id ?? "lead-1",
    name: overrides.name ?? "Test Lead",
    status: overrides.status ?? "new",
    received_at: overrides.received_at ?? daysAgoIso(0),
    created_at: overrides.created_at ?? daysAgoIso(0),
    followUpDue: overrides.followUpDue ?? false,
  };
}

const isDueStub = (lead) => Boolean(lead.followUpDue);

console.log("\nDashboard & Leads Quick-Filter Tests\n");

await test("1. New lead received yesterday remains included in New / Uncontacted Leads", () => {
  const yesterdayLead = makeLead({
    id: "yesterday",
    status: "new",
    received_at: daysAgoIso(1),
    created_at: daysAgoIso(1),
  });

  assert.equal(isNewUncontactedLead(yesterdayLead), true);
  assert.equal(matchesLeadQuickFilter(yesterdayLead, "new", isDueStub), true);

  const counts = computeLeadQuickFilterCounts([yesterdayLead], isDueStub);
  assert.equal(counts.new, 1);
  // New leads are excluded from Dashboard Total Active, but included in Leads page Active quick filter
  assert.equal(countDashboardActiveLeads([yesterdayLead]), 0);
  assert.equal(counts.contacted_follow_up, 0);
  assert.equal(counts.active, 1);
});

await test("2. New lead received several days or months ago remains included regardless of age", () => {
  const leads = [
    makeLead({ id: "today", status: "new", received_at: daysAgoIso(0), created_at: daysAgoIso(0) }),
    makeLead({ id: "five-days", status: "new", received_at: daysAgoIso(5), created_at: daysAgoIso(5) }),
    makeLead({ id: "forty-days", status: "new", received_at: daysAgoIso(40), created_at: daysAgoIso(40) }),
  ];

  for (const lead of leads) {
    assert.equal(isNewUncontactedLead(lead), true);
    assert.equal(matchesLeadQuickFilter(lead, "new", isDueStub), true);
  }

  const counts = computeLeadQuickFilterCounts(leads, isDueStub);
  assert.equal(counts.new, 3);
  assert.equal(countDashboardActiveLeads(leads), 0);
  assert.equal(counts.contacted_follow_up, 0);
  assert.equal(counts.active, 3);
});

await test("3. Transition new -> contacted leaves New / Uncontacted and enters Dashboard Total Active", () => {
  const lead = makeLead({ id: "l-contacted", status: "new", received_at: daysAgoIso(0) });

  assert.equal(computeLeadQuickFilterCounts([lead], isDueStub).new, 1);
  assert.equal(countDashboardActiveLeads([lead]), 0);
  assert.equal(computeLeadQuickFilterCounts([lead], isDueStub).active, 1);

  const updated = { ...lead, status: "contacted" };
  assert.equal(isNewUncontactedLead(updated), false);
  assert.equal(isDashboardActiveLead(updated), true);
  assert.equal(isActiveQuickFilterLead(updated), true);
  assert.equal(matchesLeadQuickFilter(updated, "new", isDueStub), false);
  assert.equal(matchesLeadQuickFilter(updated, "contacted_follow_up", isDueStub), true);
  assert.equal(matchesLeadQuickFilter(updated, "active", isDueStub), true);

  const countsAfter = computeLeadQuickFilterCounts([updated], isDueStub);
  assert.equal(countsAfter.new, 0);
  assert.equal(countDashboardActiveLeads([updated]), 1);
  assert.equal(countsAfter.contacted_follow_up, 1);
  assert.equal(countsAfter.active, 1);
});

await test("4. Transition new -> follow_up leaves New / Uncontacted and enters Dashboard Total Active", () => {
  const lead = makeLead({ id: "l-followup", status: "new", received_at: daysAgoIso(2) });

  assert.equal(computeLeadQuickFilterCounts([lead], isDueStub).new, 1);
  assert.equal(countDashboardActiveLeads([lead]), 0);
  assert.equal(computeLeadQuickFilterCounts([lead], isDueStub).active, 1);

  const updated = { ...lead, status: "follow_up", followUpDue: true };
  assert.equal(isNewUncontactedLead(updated), false);
  assert.equal(isDashboardActiveLead(updated), true);
  assert.equal(isActiveQuickFilterLead(updated), true);
  assert.equal(matchesLeadQuickFilter(updated, "new", isDueStub), false);
  assert.equal(matchesLeadQuickFilter(updated, "contacted_follow_up", isDueStub), true);
  assert.equal(matchesLeadQuickFilter(updated, "active", isDueStub), true);
  assert.equal(matchesLeadQuickFilter(updated, "follow_ups", isDueStub), true);

  const countsAfter = computeLeadQuickFilterCounts([updated], isDueStub);
  assert.equal(countsAfter.new, 0);
  assert.equal(countDashboardActiveLeads([updated]), 1);
  assert.equal(countsAfter.contacted_follow_up, 1);
  assert.equal(countsAfter.active, 1);
  assert.equal(countsAfter.follow_ups, 1);
});

await test("5. converted, lost, and unqualified are excluded from New, Dashboard Active, and Leads Active", () => {
  const terminalLeads = [
    makeLead({ id: "c1", status: "converted", received_at: daysAgoIso(0) }),
    makeLead({ id: "l1", status: "lost", received_at: daysAgoIso(0) }),
    makeLead({ id: "u1", status: "unqualified", received_at: daysAgoIso(0) }),
  ];

  for (const lead of terminalLeads) {
    assert.equal(isNewUncontactedLead(lead), false, `${lead.status} must not be new`);
    assert.equal(isDashboardActiveLead(lead), false, `${lead.status} must not be dashboard active`);
    assert.equal(isActiveQuickFilterLead(lead), false, `${lead.status} must not be quick-filter active`);
    assert.equal(matchesLeadQuickFilter(lead, "new", isDueStub), false);
    assert.equal(matchesLeadQuickFilter(lead, "contacted_follow_up", isDueStub), false);
    assert.equal(matchesLeadQuickFilter(lead, "active", isDueStub), false);
  }

  const counts = computeLeadQuickFilterCounts(terminalLeads, isDueStub);
  assert.equal(counts.new, 0);
  assert.equal(counts.contacted_follow_up, 0);
  assert.equal(counts.active, 0);
  assert.equal(countDashboardActiveLeads(terminalLeads), 0);
  assert.equal(counts.converted, 1);
});

await test("6. New leads are included in Leads Active quick filter but excluded from Dashboard Total Active & drill-down", () => {
  const dataset = [
    makeLead({ id: "1", status: "new", received_at: daysAgoIso(0) }),
    makeLead({ id: "2", status: "new", received_at: daysAgoIso(3) }),
    makeLead({ id: "3", status: "contacted", received_at: daysAgoIso(0) }),
    makeLead({ id: "4", status: "follow_up", received_at: daysAgoIso(1), followUpDue: true }),
    makeLead({ id: "5", status: "follow_up", received_at: daysAgoIso(4), followUpDue: false }),
    makeLead({ id: "6", status: "converted", received_at: daysAgoIso(0) }),
    makeLead({ id: "7", status: "lost", received_at: daysAgoIso(0) }),
  ];

  const counts = computeLeadQuickFilterCounts(dataset, isDueStub);
  const dashboardActiveCount = countDashboardActiveLeads(dataset);

  // Dashboard Total Active counts only contacted (1) + follow_up (2) = 3
  assert.equal(dashboardActiveCount, 3);
  assert.equal(counts.contacted_follow_up, dashboardActiveCount);

  // Leads page Active quick filter preserves new (2) + contacted (1) + follow_up (2) = 5
  assert.deepEqual(counts, {
    all: 7,
    new: 2,
    active: 5,
    contacted_follow_up: 3,
    follow_ups: 1,
    converted: 1,
  });

  // Dashboard Total Active drill-down returns ONLY contacted and follow_up rows
  const drillDownRows = dataset.filter((lead) =>
    matchesLeadQuickFilter(lead, "contacted_follow_up", isDueStub),
  );
  assert.deepEqual(
    drillDownRows.map((l) => l.id),
    ["3", "4", "5"],
  );
  assert.equal(drillDownRows.length, dashboardActiveCount);

  // Leads page Active quick filter still returns new + contacted + follow_up rows
  const activeQuickFilterRows = dataset.filter((lead) =>
    matchesLeadQuickFilter(lead, "active", isDueStub),
  );
  assert.deepEqual(
    activeQuickFilterRows.map((l) => l.id),
    ["1", "2", "3", "4", "5"],
  );

  // Every quick-filter count agrees with its filtered rows
  for (const filterKey of ["all", "new", "active", "contacted_follow_up", "follow_ups", "converted"]) {
    const matchedRows = dataset.filter((lead) => matchesLeadQuickFilter(lead, filterKey, isDueStub));
    assert.equal(
      matchedRows.length,
      counts[filterKey],
      `Row count for '${filterKey}' must match quick-filter badge count`,
    );
  }
});

await test("7. Dashboard cards drill down to matching filters and App.tsx preserves Leads Active quick filter", () => {
  // Dashboard New / Uncontacted Leads card & navigation
  assert.match(appSource, /label:\s*'New \/ Uncontacted Leads'/);
  assert.match(appSource, /note:\s*'Awaiting first status update'/);
  assert.match(appSource, /onClick:\s*\(\)\s*=>\s*onNavigateFilteredLeads\('new'\)/);

  // Dashboard Total Active card uses countDashboardActiveLeads and navigates to 'contacted_follow_up'
  assert.match(appSource, /countDashboardActiveLeads\(leads\)/);
  assert.match(
    appSource,
    /label:\s*'Total active leads'[\s\S]*?note:\s*'Contacted & follow-up'[\s\S]*?onClick:\s*\(\)\s*=>\s*onNavigateFilteredLeads\('contacted_follow_up'\)/,
  );

  // LeadsPage keeps 'active' quick filter and renders the active 'contacted_follow_up' drill-down pill
  assert.match(appSource, /quickFilter === 'active' \? 'active' : ''/);
  assert.match(appSource, /Active leads <b>\{filterCounts\.active\}<\/b>/);
  assert.match(appSource, /quickFilter === 'contacted_follow_up' &&/);
  assert.match(appSource, /Contacted &amp; follow-up <b>\{filterCounts\.contacted_follow_up\}<\/b>/);

  // LeadsPage New / Uncontacted quick filter uses 'new' key and shared helpers
  assert.match(appSource, /quickFilter === 'new' \? 'active' : ''/);
  assert.match(appSource, /onClick=\{\(\) => onQuickFilterChange\('new'\)\}/);
  assert.match(appSource, /New \/ Uncontacted Leads <b>\{filterCounts\.new\}<\/b>/);
  assert.match(appSource, /computeLeadQuickFilterCounts\(leads, isFollowUpDue\)/);
  assert.match(appSource, /matchesLeadQuickFilter\(lead, quickFilter, isFollowUpDue\)/);

  // No stale 'today' quick filter key or old labels
  assert.doesNotMatch(appSource, /Today's new/);
  assert.doesNotMatch(appSource, /onNavigateFilteredLeads\('today'\)/);
  assert.doesNotMatch(appSource, /onQuickFilterChange\('today'\)/);
  assert.doesNotMatch(appSource, /quickFilter === 'today'/);

  // Existing date helpers preserved intact
  assert.match(appSource, /function isReceivedToday\(/);
  assert.match(appSource, /function getLocalTodayDate\(/);
  assert.match(appSource, /function isFollowUpDue\(/);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
