import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const utilsTs = fs.readFileSync(path.join(repoRoot, 'src', 'lib', 'attendanceUtils.ts'), 'utf8');
const { code: compiledJs } = await transform(utilsTs, {
  loader: 'ts',
  format: 'esm',
  target: 'esnext',
});
const utils = await import(
  `data:text/javascript;base64,${Buffer.from(compiledJs, 'utf8').toString('base64')}`
);

const appSource = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');
const viewSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'attendance', 'AttendanceView.tsx'),
  'utf8',
);
const modalsSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'components', 'attendance', 'AttendanceModals.tsx'),
  'utf8',
);
const cssSource = fs.readFileSync(
  path.join(repoRoot, 'src', 'styles', 'attendance.css'),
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

await test('1. attendanceUtils pure helpers format shift threshold, distances, durations, and date shifts', () => {
  assert.equal(utils.formatShiftThreshold('10:00:00'), '10:00 AM IST');
  assert.equal(utils.formatShiftThreshold('09:30:00'), '9:30 AM IST');
  assert.equal(utils.formatShiftThreshold('14:15:00'), '2:15 PM IST');
  assert.equal(utils.formatDistanceMeters(42.4), '42 m');
  assert.equal(utils.formatDistanceMeters(1520), '1.52 km');
  assert.equal(utils.formatDistanceMeters(null), '—');
  assert.equal(
    utils.calculateWorkDuration('2026-12-10T04:00:00.000Z', '2026-12-10T12:35:00.000Z'),
    '8h 35m',
  );
  assert.equal(utils.shiftDateString('2026-12-10', -1), '2026-12-09');
  assert.equal(utils.shiftDateString('2026-12-10', 1), '2026-12-11');
  assert.equal(utils.shiftDateString('2026-03-01', -1), '2026-02-28');
});

await test('2. AttendanceView excludes admins, preserves 5 KPI metrics, date nav, and conditional Clear filters', () => {
  assert.match(viewSource, /profiles\.filter\(\(p\) => p\.is_active && p\.role !== 'admin'\)/);
  assert.match(viewSource, /Active Team/);
  assert.match(viewSource, /On Time/);
  assert.match(viewSource, /Late Arrivals/);
  assert.match(viewSource, /Incomplete/);
  assert.match(viewSource, /Not Checked In/);
  assert.match(viewSource, /handlePrevDay/);
  assert.match(viewSource, /handleNextDay/);
  assert.match(viewSource, /handleSetToday/);
  assert.match(viewSource, /handleSetYesterday/);
  assert.match(viewSource, /\{hasActiveFilters && \(/);
  assert.match(viewSource, /Clear filters/);
  assert.doesNotMatch(viewSource, /pagination/i);
});

await test('3. AttendanceView preserves GPS distance, accuracy, Google Maps links, audit badges, and Correct/Mark actions', () => {
  assert.match(viewSource, /formatDistanceMeters\(rec\.check_in_distance_meters\)/);
  assert.match(viewSource, /Math\.round\(rec\.check_in_accuracy \|\| 0\)/);
  assert.match(viewSource, /https:\/\/www\.google\.com\/maps\?q=\$\{rec\.check_in_lat\},\$\{rec\.check_in_lng\}/);
  assert.match(viewSource, /https:\/\/www\.google\.com\/maps\?q=\$\{rec\.check_out_lat\},\$\{rec\.check_out_lng\}/);
  assert.match(viewSource, /rec\.is_corrected/);
  assert.match(viewSource, /Reason: \{rec\.correction_reason\}/);
  assert.match(viewSource, /\{rec \? 'Correct' : 'Mark'\}/);
});

await test('4. AttendanceModals preserve exact Supabase RPCs, +05:30 IST timestamps, audit reason validation, and safe close', () => {
  assert.match(modalsSource, /supabase\.rpc\('admin_correct_attendance'/);
  assert.match(modalsSource, /supabase\.rpc\('admin_create_attendance_record'/);
  assert.match(modalsSource, /\.from\('attendance_settings'\)\s*\.update\(payload\)\s*\.eq\('id', 'default'\)/);
  assert.match(modalsSource, /new Date\(`\$\{date\}T\$\{checkInTime\}:00\+05:30`\)\.toISOString\(\)/);
  assert.match(modalsSource, /new Date\(`\$\{date\}T\$\{checkOutTime\}:00\+05:30`\)\.toISOString\(\)/);
  assert.match(modalsSource, /reason\.trim\(\)\.length < 5/);
  assert.match(modalsSource, /Immutable Audit Trail/);
  assert.match(modalsSource, /Recorded Evidence/);
  assert.match(modalsSource, /if \(event\.key === 'Escape' && !loading\) onClose\(\)/);
  assert.match(modalsSource, /if \(e\.target === e\.currentTarget && !loading\) onClose\(\)/);
});

await test('5. App.tsx wires AttendanceView and topbar-attendance while leaving DashboardAttendanceWidget intact', () => {
  assert.match(appSource, /import \{ AttendanceView \} from '@\/components\/attendance\/AttendanceView'/);
  assert.match(appSource, /page === 'attendance' \? 'topbar topbar-attendance'/);
  assert.match(appSource, /\{isAdmin && page === 'attendance' && <AttendanceView profile=\{profile\} profiles=\{profiles\} \/>\}/);
  assert.doesNotMatch(appSource, /^function AttendanceAdminPage\(/m);
  assert.doesNotMatch(appSource, /^function AttendanceCorrectionModal\(/m);
  assert.doesNotMatch(appSource, /^function AttendanceSettingsModal\(/m);
  assert.doesNotMatch(appSource, /^function AttendanceManualEntryModal\(/m);
  assert.match(appSource, /^function DashboardAttendanceWidget\(/m);
  assert.match(appSource, /attendanceWidget=\{!isAdmin \? <DashboardAttendanceWidget profile=\{profile\} \/> : null\}/);
});

await test('6. src/styles/attendance.css scopes all CSS selectors under Attendance-only prefixes', () => {
  const lines = cssSource.split(/\r?\n/);
  const unscoped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith('.')) continue;
    if (
      !trimmed.startsWith('.topbar.topbar-attendance') &&
      !trimmed.startsWith('.crm-attendance') &&
      !trimmed.startsWith('.crm-att-modal')
    ) {
      unscoped.push(`${i + 1}: ${trimmed}`);
    }
  }
  assert.deepEqual(unscoped, [], `Found unscoped CSS selectors: ${unscoped.join('; ')}`);
});

console.log(`\nAll ${passed} Attendance view & modal tests passed.`);
