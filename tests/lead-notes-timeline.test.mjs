import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const leadNotesTs = fs.readFileSync(path.join(repoRoot, 'src', 'lib', 'leadNotes.ts'), 'utf8');
const { code: compiledJs } = await transform(leadNotesTs, {
  loader: 'ts',
  format: 'esm',
  target: 'esnext',
});
const leadNotesLib = await import(
  `data:text/javascript;base64,${Buffer.from(compiledJs, 'utf8').toString('base64')}`
);

const migrationSql = fs.readFileSync(
  path.join(repoRoot, 'supabase', 'migrations', '20261210163000_create_lead_notes.sql'),
  'utf8',
);
const timelineSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'LeadNotesTimeline.tsx'),
  'utf8',
);
const callModalSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'CallWorkflowModal.tsx'),
  'utf8',
);
const deletedLeadsSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'leads', 'DeletedLeadsView.tsx'),
  'utf8',
);
const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

test('1. Migration creates append-only public.lead_notes with indexes, server trigger, strict RLS, and zero leads.notes mutations', () => {
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS public\.lead_notes/i);
  assert.match(migrationSql, /lead_id uuid NOT NULL REFERENCES public\.leads\(id\) ON DELETE CASCADE/i);
  assert.match(migrationSql, /author_id uuid NOT NULL DEFAULT auth\.uid\(\) REFERENCES public\.profiles\(id\)/i);
  assert.match(migrationSql, /content text NOT NULL CHECK \(length\(btrim\(content, E' \\t\\n\\r\\f\\v'\)\) > 0\)/i);
  assert.match(migrationSql, /ON public\.lead_notes \(lead_id, created_at DESC\)/i);
  assert.match(migrationSql, /ON public\.lead_notes \(author_id\)/i);
  assert.match(migrationSql, /NEW\.author_id := auth\.uid\(\);/);
  assert.match(migrationSql, /NEW\.created_at := now\(\);/);
  assert.match(migrationSql, /GRANT SELECT, INSERT ON public\.lead_notes TO authenticated/i);
  assert.doesNotMatch(migrationSql, /GRANT.*(UPDATE|DELETE).*ON public\.lead_notes TO authenticated/i);
  assert.match(migrationSql, /l\.assigned_to = auth\.uid\(\)\s+AND l\.deleted_at IS NULL/i);
  assert.match(migrationSql, /FOR UPDATE[\s\S]*?USING \(false\)/i);
  assert.match(migrationSql, /FOR DELETE[\s\S]*?USING \(false\)/i);
  assert.doesNotMatch(migrationSql, /UPDATE\s+public\.leads\s+SET\s+notes/i);
});

test('2. Pure helpers validate content, sort newest-first, and serialize notes for client conversion', () => {
  assert.equal(leadNotesLib.isValidLeadNoteContent(''), false);
  assert.equal(leadNotesLib.isValidLeadNoteContent('   \n\t  '), false);
  assert.equal(leadNotesLib.isValidLeadNoteContent('Spoke via Wispr dictation'), true);

  const sorted = leadNotesLib.sortLeadNotesNewestFirst([
    { id: '1', created_at: '2026-12-08T10:00:00Z' },
    { id: '3', created_at: '2026-12-10T10:00:00Z' },
    { id: '2', created_at: '2026-12-09T10:00:00Z' },
  ]);
  assert.deepEqual(
    sorted.map((n) => n.id),
    ['3', '2', '1'],
  );

  const clientNotes = leadNotesLib.buildClientNotesFromLead({
    leadNotes: [
      {
        id: 'n1',
        lead_id: 'l1',
        author_id: 'u1',
        content: 'First call note',
        created_at: '2026-12-09T05:00:00.000Z',
      },
      {
        id: 'n2',
        lead_id: 'l1',
        author_id: 'u2',
        content: 'Confirmed budget of 50k',
        created_at: '2026-12-10T06:00:00.000Z',
      },
    ],
    legacyEditableNotes: 'Old spreadsheet note',
    profiles: [
      { id: 'u1', full_name: 'Anu' },
      { id: 'u2', full_name: 'Mohamed' },
    ],
  });

  assert.ok(clientNotes.indexOf('Confirmed budget of 50k') < clientNotes.indexOf('First call note'));
  assert.match(clientNotes, /Mohamed/);
  assert.match(clientNotes, /Anu/);
  assert.match(clientNotes, /\[Earlier Note \(Legacy\)\]\nOld spreadsheet note/);
});

test('3. LeadNotesTimeline supports newest-first display, Wispr Flow composer, explicit Add Note, and read-only legacy note', () => {
  assert.match(timelineSource, /sortLeadNotesNewestFirst\(notes\)/);
  assert.match(timelineSource, /Add Note/);
  assert.match(timelineSource, /Wispr Flow/);
  assert.match(timelineSource, /Earlier Note \(Legacy\)/);
  assert.match(timelineSource, /await onAddNote\(trimmed\);\s*\/\/ Clear composer ONLY after a confirmed insert\s*setDraft\(''\);/);
  assert.doesNotMatch(timelineSource, /onBlur=/);
  assert.match(timelineSource, /!readOnly && onAddNote/);
});

test('4. CallWorkflowModal keeps Call History exclusively in lead_call_logs and stops duplicating into leads.notes', () => {
  assert.doesNotMatch(callModalSource, /notes:\s*\(lead\.notes/);
  assert.match(callModalSource, /interaction_type:/);
  assert.match(callModalSource, /qualification_result:\s*'qualified'/);
  assert.match(callModalSource, /qualification_result:\s*'unqualified'/);
});

test('5. App.tsx preserves legacy leads.notes on edit, inserts initial manual note into lead_notes, and preserves all notes on conversion', () => {
  assert.match(appSource, /const \{ notes: rawFormNotes, \.\.\.leadFields \} = form;/);
  assert.match(appSource, /await supabase\.from\('leads'\)\.update\(basePayload\)\.eq\('id', id\)/);
  assert.match(appSource, /if \(!id && initialManualNote\)/);
  assert.match(appSource, /\.from\('lead_notes'\)\s*\.insert\(\{/);
  assert.match(appSource, /buildClientNotesFromLead\(\{/);
  assert.match(appSource, /<LeadNotesTimeline/);
  assert.match(appSource, /Initial internal note \(optional\)/);
});

test('6. DeletedLeadDetailModal loads lead_notes and renders LeadNotesTimeline read-only with legacy separation', () => {
  assert.match(deletedLeadsSource, /\.from\('lead_notes'\)/);
  assert.match(deletedLeadsSource, /resolveLeadMetaResponses\(lead\)\.editableNotes/);
  assert.match(deletedLeadsSource, /<LeadNotesTimeline[\s\S]*?readOnly/);
});

console.log(`\nAll ${passed} Lead Internal Notes timeline tests passed.`);
