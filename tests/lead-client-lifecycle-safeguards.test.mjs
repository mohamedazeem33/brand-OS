import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const statusActionsTs = fs.readFileSync(
  path.join(repoRoot, 'src', 'lib', 'leadStatusActions.ts'),
  'utf8',
);
const { code: compiledJs } = await transform(statusActionsTs, {
  loader: 'ts',
  format: 'esm',
  target: 'esnext',
});
const statusActions = await import(
  `data:text/javascript;base64,${Buffer.from(compiledJs, 'utf8').toString('base64')}`
);

const {
  requiresLinkedClientStatusChangeConfirmation,
  executeInlineLeadStatusUpdate,
} = statusActions;

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const deletedLeadsViewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'DeletedLeadsView.tsx'),
  'utf8',
);

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

await test('1. Linked converted lead changing to another status requires confirmation without touching DB', async () => {
  assert.equal(
    requiresLinkedClientStatusChangeConfirmation({
      currentStatus: 'converted',
      nextStatus: 'new',
      hasLinkedClient: true,
    }),
    true,
  );
  assert.equal(
    requiresLinkedClientStatusChangeConfirmation({
      currentStatus: 'converted',
      nextStatus: 'contacted',
      hasLinkedClient: true,
    }),
    true,
  );

  let dbCalls = 0;
  let reloads = 0;
  const confirmCalls = [];

  const result = await executeInlineLeadStatusUpdate({
    lead: { id: 'lead-linked-1', status: 'converted' },
    nextStatus: 'new',
    hasLinkedClient: true,
    updateLeadStatusInDb: async () => {
      dbCalls += 1;
    },
    reloadData: async () => {
      reloads += 1;
    },
    onRequireConversion: () => {
      throw new Error('Should not trigger conversion when reverting from converted');
    },
    onRequireLinkedRevertConfirmation: (lead, nextStatus) => {
      confirmCalls.push({ leadId: lead.id, nextStatus });
    },
  });

  assert.equal(result.status, 'requires_linked_revert_confirmation');
  assert.equal(dbCalls, 0, 'Cancelling or pausing for confirmation must not write to DB');
  assert.equal(reloads, 0);
  assert.deepEqual(confirmCalls, [{ leadId: 'lead-linked-1', nextStatus: 'new' }]);
});

await test('2. Confirming linked lead status change updates ONLY leads.status and reloads data', async () => {
  const dbCalls = [];
  let reloads = 0;
  let confirmTriggered = false;

  const result = await executeInlineLeadStatusUpdate({
    lead: { id: 'lead-linked-1', status: 'converted' },
    nextStatus: 'new',
    hasLinkedClient: true,
    confirmedLinkedRevert: true,
    updateLeadStatusInDb: async (leadId, patch) => {
      dbCalls.push({ leadId, patch });
    },
    reloadData: async () => {
      reloads += 1;
    },
    onRequireConversion: () => {},
    onRequireLinkedRevertConfirmation: () => {
      confirmTriggered = true;
    },
  });

  assert.equal(result.status, 'updated');
  assert.equal(confirmTriggered, false);
  assert.deepEqual(dbCalls, [{ leadId: 'lead-linked-1', patch: { status: 'new' } }]);
  assert.equal(reloads, 1);
});

await test('3. Leads without a linked client never show the linked-client status warning', async () => {
  assert.equal(
    requiresLinkedClientStatusChangeConfirmation({
      currentStatus: 'converted',
      nextStatus: 'new',
      hasLinkedClient: false,
    }),
    false,
  );
  assert.equal(
    requiresLinkedClientStatusChangeConfirmation({
      currentStatus: 'contacted',
      nextStatus: 'new',
      hasLinkedClient: true,
    }),
    false,
  );

  const dbCalls = [];
  let confirmTriggered = false;

  const result = await executeInlineLeadStatusUpdate({
    lead: { id: 'lead-unlinked-1', status: 'converted' },
    nextStatus: 'new',
    hasLinkedClient: false,
    updateLeadStatusInDb: async (leadId, patch) => {
      dbCalls.push({ leadId, patch });
    },
    reloadData: async () => {},
    onRequireConversion: () => {},
    onRequireLinkedRevertConfirmation: () => {
      confirmTriggered = true;
    },
  });

  assert.equal(result.status, 'updated');
  assert.equal(confirmTriggered, false);
  assert.deepEqual(dbCalls, [{ leadId: 'lead-unlinked-1', patch: { status: 'new' } }]);
});

await test('4. App.tsx renders linked-lead status confirmation for both inline updates and LeadEditor saves', () => {
  // Inline confirmation modal & handlers
  assert.match(appSource, /onRequireLinkedRevertConfirmation:\s*\(targetLead, targetStatus\)/);
  assert.match(appSource, /const handleConfirmInlineLinkedRevert = async \(\) =>/);
  assert.match(
    appSource,
    /This lead already has a linked client record\. Changing its status will not remove or modify that client\./,
  );
  assert.match(appSource, /Confirm status change/);

  // LeadEditor save guard & confirmation modal
  assert.match(
    appSource,
    /requiresLinkedClientStatusChangeConfirmation\(\{\s*currentStatus: initial\.status,\s*nextStatus: formToSubmit\.status,\s*hasLinkedClient,\s*\}\)/,
  );
  assert.match(appSource, /const handleConfirmLinkedStatusRevert = async \(\) =>/);
  assert.match(appSource, /\{showLinkedRevertConfirm && pendingRevertForm && \(/);
});

await test('5. Linked lead deletion shows explicit warning while deleteLead never modifies clients', () => {
  assert.match(appSource, /\{hasLinkedClient && \(\s*<div className="crm-linked-warning-box" role="alert">/);
  assert.match(appSource, /Linked client will remain in Clients/);
  assert.match(
    appSource,
    /Moving this lead to Deleted Leads will not remove or modify that client\./,
  );

  // Verify deleteLead only updates leads.deleted_at / deleted_by and never touches clients
  const deleteLeadMatch = appSource.match(/const deleteLead = async \(id: string\) => \{[\s\S]*?\n  \};/);
  assert.ok(deleteLeadMatch, 'deleteLead function must exist');
  assert.match(deleteLeadMatch[0], /\.from\('leads'\)/);
  assert.doesNotMatch(deleteLeadMatch[0], /\.from\('clients'\)/);
});

await test('6. Deleted Leads wires hasLinkedClient into DeletedLeadDetailModal and preserves restore', () => {
  assert.match(
    appSource,
    /<DeletedLeadsView[\s\S]*?leads=\{deletedLeads\}[\s\S]*?clients=\{clients\}[\s\S]*?profiles=\{profiles\}/,
  );
  assert.match(
    deletedLeadsViewSource,
    /<DeletedLeadDetailModal\s+lead=\{selectedLead\}\s+hasLinkedClient=\{clients\.some\(\(client\) => client\.lead_id === selectedLead\.id\)\}/,
  );
  assert.match(
    deletedLeadsViewSource,
    /export function DeletedLeadDetailModal<T extends ArchiveLeadRecord>\(\{\s*lead,\s*hasLinkedClient = false,/,
  );
  assert.match(deletedLeadsViewSource, /Linked client in Clients/);
  assert.match(deletedLeadsViewSource, /Restore lead/);
});

await test('7. Existing conversion and idempotent restoration behaviour remain intact', async () => {
  // Unlinked lead -> converted still triggers conversion workflow
  let convertCalls = 0;
  let dbCalls = 0;
  const convResult = await executeInlineLeadStatusUpdate({
    lead: { id: 'lead-new-1', status: 'new' },
    nextStatus: 'converted',
    hasLinkedClient: false,
    updateLeadStatusInDb: async () => {
      dbCalls += 1;
    },
    reloadData: async () => {},
    onRequireConversion: () => {
      convertCalls += 1;
    },
    onRequireLinkedRevertConfirmation: () => {
      throw new Error('Should not trigger revert confirmation when converting');
    },
  });
  assert.equal(convResult.status, 'requires_conversion');
  assert.equal(convertCalls, 1);
  assert.equal(dbCalls, 0);

  // Linked lead -> converted idempotently restores status without confirmation or duplicate client
  const restoreDbCalls = [];
  const restoreResult = await executeInlineLeadStatusUpdate({
    lead: { id: 'lead-linked-2', status: 'new' },
    nextStatus: 'converted',
    hasLinkedClient: true,
    updateLeadStatusInDb: async (leadId, patch) => {
      restoreDbCalls.push({ leadId, patch });
    },
    reloadData: async () => {},
    onRequireConversion: () => {
      throw new Error('Should not re-open conversion dialog for already linked lead');
    },
    onRequireLinkedRevertConfirmation: () => {
      throw new Error('Should not trigger revert confirmation when restoring converted');
    },
  });
  assert.equal(restoreResult.status, 'updated');
  assert.deepEqual(restoreDbCalls, [{ leadId: 'lead-linked-2', patch: { status: 'converted' } }]);
});

console.log(`\nAll ${passed} Lead-to-Client lifecycle safeguard tests passed.`);
