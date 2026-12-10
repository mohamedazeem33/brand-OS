import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  Plus,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UsersRound,
  UserX,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  calculateWorkDuration,
  formatAttendanceTime,
  formatDistanceMeters,
  formatShiftThreshold,
  getTodayDateString,
  getYesterdayDateString,
  shiftDateString,
  type AttendanceRecord,
  type AttendanceSettings,
} from '@/lib/attendanceUtils';
import {
  AttendanceCorrectionModal,
  AttendanceManualEntryModal,
  AttendanceSettingsModal,
  type AttendanceProfile,
} from '@/components/attendance/AttendanceModals';
import '@/styles/attendance.css';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AttendanceView({
  profiles,
}: {
  profile: AttendanceProfile;
  profiles: AttendanceProfile[];
}) {
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayDateString());
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [settings, setSettings] = useState<AttendanceSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  // Modal states
  const [selectedCorrection, setSelectedCorrection] = useState<{
    record?: AttendanceRecord;
    profile: AttendanceProfile;
    date: string;
  } | null>(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);

  // Exclude admin role completely from employee attendance listings and metrics
  const employeeProfiles = useMemo(
    () => profiles.filter((p) => p.is_active && p.role !== 'admin'),
    [profiles],
  );
  const employeeProfileIds = useMemo(
    () => new Set(employeeProfiles.map((p) => p.id)),
    [employeeProfiles],
  );
  const employeeRecords = useMemo(
    () => records.filter((r) => employeeProfileIds.has(r.profile_id)),
    [records, employeeProfileIds],
  );
  const todayStr = useMemo(() => getTodayDateString(), []);
  const yesterdayStr = useMemo(() => getYesterdayDateString(), []);

  const loadData = async () => {
    setLoading(true);
    setDataError('');
    try {
      const [settingsRes, recordsRes] = await Promise.all([
        supabase.from('attendance_settings').select('*').eq('id', 'default').maybeSingle(),
        supabase.from('attendance_records').select('*').eq('attendance_date', selectedDate),
      ]);

      if (settingsRes.error) throw settingsRes.error;
      if (recordsRes.error) throw recordsRes.error;

      if (settingsRes.data) setSettings(settingsRes.data);
      if (recordsRes.data) setRecords(recordsRes.data);
    } catch (err: any) {
      console.error('Error loading attendance admin data:', err);
      setDataError('Unable to load attendance records: ' + (err.message || 'Unknown error'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedDate]);

  // Quick date switches
  const handleSetToday = () => setSelectedDate(todayStr);
  const handleSetYesterday = () => setSelectedDate(yesterdayStr);
  const handlePrevDay = () => setSelectedDate((current) => shiftDateString(current, -1));
  const handleNextDay = () => setSelectedDate((current) => shiftDateString(current, 1));

  // Metrics computation for selected date (strictly employee records, excluding admin)
  const metrics = useMemo(() => {
    const totalActive = employeeProfiles.length;
    const checkedInCount = employeeRecords.filter((r) => r.check_in_time).length;
    const onTimeCount = employeeRecords.filter((r) => r.status === 'present').length;
    const lateCount = employeeRecords.filter((r) => r.status === 'late').length;
    const incompleteCount = employeeRecords.filter((r) => r.check_in_time && !r.check_out_time).length;
    const absentCount = Math.max(0, totalActive - checkedInCount);

    return { totalActive, checkedInCount, onTimeCount, lateCount, incompleteCount, absentCount };
  }, [employeeProfiles, employeeRecords]);

  // Filtered rows (strictly employees, excluding admin)
  const filteredEmployees = useMemo(() => {
    return employeeProfiles.filter((emp) => {
      const matchesSearch =
        !searchQuery.trim() ||
        emp.full_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        emp.email.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesRole = roleFilter === 'all' || emp.role === roleFilter;

      const matchedRecord = employeeRecords.find((r) => r.profile_id === emp.id);
      let derivedStatus = 'absent';
      if (matchedRecord) {
        if (!matchedRecord.check_out_time && selectedDate < todayStr) {
          derivedStatus = 'incomplete';
        } else {
          derivedStatus = matchedRecord.status;
        }
      }

      const matchesStatus = statusFilter === 'all' || derivedStatus === statusFilter;

      return matchesSearch && matchesRole && matchesStatus;
    });
  }, [employeeProfiles, employeeRecords, searchQuery, roleFilter, statusFilter, selectedDate, todayStr]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 || roleFilter !== 'all' || statusFilter !== 'all';

  const handleClearFilters = () => {
    setSearchQuery('');
    setRoleFilter('all');
    setStatusFilter('all');
  };

  return (
    <div className="crm-attendance">
      <div className="crm-attendance-inner">
        <header className="crm-attendance-header">
          <div>
            <span className="crm-attendance-eyebrow">Office Operations</span>
            <h1 className="crm-attendance-title">Attendance</h1>

          </div>

          <div className="crm-attendance-header-actions">
            <button
              type="button"
              className="crm-attendance-secondary-btn"
              onClick={() => setShowSettingsModal(true)}
            >
              <Settings size={15} />
              <span>Office Settings</span>
            </button>

            <button
              type="button"
              className="crm-attendance-primary-btn"
              onClick={() => setShowManualModal(true)}
            >
              <Plus size={16} strokeWidth={2.4} />
              <span>Manual Entry</span>
            </button>
          </div>
        </header>

        {/* Date Navigation & Filter Toolbar */}
        <div className="crm-attendance-toolbar">
          <div className="crm-attendance-date-group">
            <button
              type="button"
              className="crm-attendance-date-nav-btn"
              onClick={handlePrevDay}
              aria-label="Previous day"
              title="Previous day"
            >
              <ChevronLeft size={16} />
            </button>

            <div className="crm-attendance-date-input-wrap">
              <Calendar size={15} aria-hidden="true" />
              <input
                type="date"
                aria-label="Select attendance date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) setSelectedDate(e.target.value);
                }}
              />
            </div>

            <button
              type="button"
              className="crm-attendance-date-nav-btn"
              onClick={handleNextDay}
              aria-label="Next day"
              title="Next day"
            >
              <ChevronRight size={16} />
            </button>

            <button
              type="button"
              className={`crm-attendance-shortcut-btn ${selectedDate === todayStr ? 'active' : ''}`}
              onClick={handleSetToday}
            >
              Today
            </button>

            <button
              type="button"
              className={`crm-attendance-shortcut-btn ${selectedDate === yesterdayStr ? 'active' : ''}`}
              onClick={handleSetYesterday}
            >
              Yesterday
            </button>
          </div>

          <span className="crm-attendance-toolbar-divider" aria-hidden="true" />

          <div className="crm-attendance-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder="Search employee..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <select
            className="crm-attendance-select"
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="all">All roles</option>
            <option value="sales">Sales</option>
            <option value="editor">Editor</option>
            <option value="script_writer">Script Writer</option>
            <option value="social_media_manager">Social Media</option>
            <option value="finance">Finance</option>
            <option value="employee">Employee</option>
          </select>

          <select
            className="crm-attendance-select"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All statuses</option>
            <option value="present">Present (On Time)</option>
            <option value="late">Late Arrival</option>
            <option value="incomplete">Incomplete / Missing Check-Out</option>
            <option value="absent">Absent / Not Checked In</option>
            <option value="half_day">Half Day</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              className="crm-attendance-clear-btn"
              onClick={handleClearFilters}
            >
              <RotateCcw size={13} />
              <span>Clear filters</span>
            </button>
          )}
        </div>

        {/* 5 KPI Summary Cards */}
        <section className="crm-attendance-kpi-grid" aria-label="Attendance summary">
          <div className="crm-attendance-kpi-card">
            <div className="crm-attendance-kpi-copy">
              <span className="crm-attendance-kpi-label">Active Team</span>
              <strong className="crm-attendance-kpi-value">{metrics.totalActive}</strong>
            </div>
            <span className="crm-attendance-kpi-icon team" aria-hidden="true">
              <UsersRound size={20} />
            </span>
          </div>

          <div className="crm-attendance-kpi-card">
            <div className="crm-attendance-kpi-copy">
              <span className="crm-attendance-kpi-label">On Time</span>
              <strong className="crm-attendance-kpi-value">{metrics.onTimeCount}</strong>
            </div>
            <span className="crm-attendance-kpi-icon present" aria-hidden="true">
              <CheckCircle2 size={20} />
            </span>
          </div>

          <div className="crm-attendance-kpi-card">
            <div className="crm-attendance-kpi-copy">
              <span className="crm-attendance-kpi-label">Late Arrivals</span>
              <strong className="crm-attendance-kpi-value">{metrics.lateCount}</strong>
            </div>
            <span className="crm-attendance-kpi-icon late" aria-hidden="true">
              <Clock3 size={20} />
            </span>
          </div>

          <div className="crm-attendance-kpi-card">
            <div className="crm-attendance-kpi-copy">
              <span className="crm-attendance-kpi-label">Incomplete</span>
              <strong className="crm-attendance-kpi-value">{metrics.incompleteCount}</strong>
            </div>
            <span className="crm-attendance-kpi-icon incomplete" aria-hidden="true">
              <AlertCircle size={20} />
            </span>
          </div>

          <div className="crm-attendance-kpi-card">
            <div className="crm-attendance-kpi-copy">
              <span className="crm-attendance-kpi-label">Not Checked In</span>
              <strong className="crm-attendance-kpi-value">{metrics.absentCount}</strong>
            </div>
            <span className="crm-attendance-kpi-icon absent" aria-hidden="true">
              <UserX size={20} />
            </span>
          </div>
        </section>

        {dataError && (
          <div className="crm-attendance-error-banner" role="alert">
            <AlertTriangle size={16} />
            <span>{dataError}</span>
            <button type="button" onClick={loadData}>
              Retry
            </button>
          </div>
        )}

        {/* Attendance Table */}
        <section className="crm-attendance-table-card">
          {loading ? (
            <div className="crm-attendance-state">
              <div className="crm-attendance-spinner" />
              <p>Loading attendance records for {selectedDate}…</p>
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="crm-attendance-state">
              <p>No employee records match the selected filters for {selectedDate}.</p>
            </div>
          ) : (
            <>
              <div className="crm-attendance-table-scroll">
                <table className="crm-attendance-table">
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>Status</th>
                      <th>Check-In</th>
                      <th>Check-Out</th>
                      <th>Work Hours</th>
                      <th>Verification</th>
                      <th className="align-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEmployees.map((emp, idx) => {
                      const rec = employeeRecords.find((r) => r.profile_id === emp.id);

                      let displayStatus = 'absent';
                      if (rec) {
                        if (!rec.check_out_time && selectedDate < todayStr) {
                          displayStatus = 'incomplete';
                        } else {
                          displayStatus = rec.status;
                        }
                      }

                      return (
                        <tr key={emp.id}>
                          <td>
                            <div className="crm-attendance-person">
                              <div className={`crm-attendance-avatar tone-${idx % 5}`}>
                                {getInitials(emp.full_name)}
                              </div>
                              <div className="crm-attendance-person-info">
                                <div className="crm-attendance-person-top">
                                  <span className="crm-attendance-person-name">{emp.full_name}</span>
                                  <span className={`crm-attendance-role-tag ${emp.role}`}>
                                    {emp.role.split('_').join(' ')}
                                  </span>
                                </div>
                                <span className="crm-attendance-person-email">{emp.email}</span>
                              </div>
                            </div>
                          </td>

                          <td>
                            <span className={`crm-attendance-status-pill ${displayStatus}`}>
                              <span className="dot" aria-hidden="true" />
                              {displayStatus === 'present'
                                ? 'Present'
                                : displayStatus === 'late'
                                  ? 'Late'
                                  : displayStatus === 'incomplete'
                                    ? 'Incomplete'
                                    : displayStatus === 'half_day'
                                      ? 'Half Day'
                                      : 'Not Checked In'}
                            </span>
                          </td>

                          <td>
                            {rec?.check_in_time ? (
                              <div>
                                <span className="crm-attendance-time-primary">
                                  {formatAttendanceTime(rec.check_in_time)}
                                </span>
                                <span className="crm-attendance-time-meta">
                                  <span>{formatDistanceMeters(rec.check_in_distance_meters)}</span>
                                  <span>·</span>
                                  <span>±{Math.round(rec.check_in_accuracy || 0)}m</span>
                                  {rec.check_in_lat && rec.check_in_lng && (
                                    <a
                                      href={`https://www.google.com/maps?q=${rec.check_in_lat},${rec.check_in_lng}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="crm-attendance-map-link"
                                      title="View check-in GPS coordinates on Google Maps"
                                    >
                                      <span>Map</span>
                                      <MapPin size={12} />
                                    </a>
                                  )}
                                </span>
                              </div>
                            ) : (
                              <div>
                                <span className="crm-attendance-time-empty">—</span>
                                <span className="crm-attendance-time-subempty">No record</span>
                              </div>
                            )}
                          </td>

                          <td>
                            {rec?.check_out_time ? (
                              <div>
                                <span className="crm-attendance-time-primary">
                                  {formatAttendanceTime(rec.check_out_time)}
                                </span>
                                <span className="crm-attendance-time-meta">
                                  <span>{formatDistanceMeters(rec.check_out_distance_meters)}</span>
                                  {rec.check_out_lat && rec.check_out_lng && (
                                    <a
                                      href={`https://www.google.com/maps?q=${rec.check_out_lat},${rec.check_out_lng}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="crm-attendance-map-link"
                                      title="View check-out GPS coordinates on Google Maps"
                                    >
                                      <span>Map</span>
                                      <MapPin size={12} />
                                    </a>
                                  )}
                                </span>
                              </div>
                            ) : (
                              <div>
                                <span className="crm-attendance-time-empty">—</span>
                                <span className="crm-attendance-time-subempty">
                                  {rec?.check_in_time ? 'Not checked out' : 'No record'}
                                </span>
                              </div>
                            )}
                          </td>

                          <td>
                            <span className="crm-attendance-hours">
                              {calculateWorkDuration(rec?.check_in_time, rec?.check_out_time)}
                            </span>
                          </td>

                          <td>
                            <div className="crm-attendance-verify-wrap">
                              {rec ? (
                                <div className="crm-attendance-verify-row">
                                  <span className={`crm-attendance-verify-pill ${rec.verification_status}`}>
                                    {rec.verification_status === 'verified' ? (
                                      <>
                                        <ShieldCheck size={13} />
                                        <span>GPS Verified</span>
                                      </>
                                    ) : rec.verification_status === 'flagged' ? (
                                      <>
                                        <ShieldAlert size={13} />
                                        <span>GPS Flagged</span>
                                      </>
                                    ) : rec.verification_status === 'manual_override' ? (
                                      <>
                                        <AlertTriangle size={13} />
                                        <span>Manual</span>
                                      </>
                                    ) : (
                                      <span>{rec.verification_status}</span>
                                    )}
                                  </span>
                                  {rec.is_corrected && (
                                    <span
                                      className="crm-attendance-audited-chip"
                                      title={rec.correction_reason || 'Record corrected by Admin'}
                                    >
                                      Audited
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="crm-attendance-verify-pill unrecorded">
                                  Unrecorded
                                </span>
                              )}

                              {rec?.is_corrected && rec.correction_reason && (
                                <span
                                  className="crm-attendance-audit-reason"
                                  title={rec.correction_reason}
                                >
                                  Reason: {rec.correction_reason}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="align-right">
                            <button
                              type="button"
                              className="crm-attendance-row-btn"
                              onClick={() =>
                                setSelectedCorrection({ record: rec, profile: emp, date: selectedDate })
                              }
                            >
                              {rec ? 'Correct' : 'Mark'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="crm-attendance-table-footer">
                <span>
                  Showing {filteredEmployees.length} of {employeeProfiles.length} employees
                </span>
              </div>
            </>
          )}
        </section>

        {selectedCorrection && (
          <AttendanceCorrectionModal
            target={selectedCorrection}
            settings={settings}
            onClose={() => setSelectedCorrection(null)}
            onSuccess={() => {
              setSelectedCorrection(null);
              loadData();
            }}
          />
        )}

        {showSettingsModal && (
          <AttendanceSettingsModal
            settings={settings}
            onClose={() => setShowSettingsModal(false)}
            onSuccess={(newSettings) => {
              setSettings(newSettings);
              setShowSettingsModal(false);
            }}
          />
        )}

        {showManualModal && (
          <AttendanceManualEntryModal
            profiles={employeeProfiles}
            defaultDate={selectedDate}
            onClose={() => setShowManualModal(false)}
            onSuccess={() => {
              setShowManualModal(false);
              loadData();
            }}
          />
        )}
      </div>
    </div>
  );
}
