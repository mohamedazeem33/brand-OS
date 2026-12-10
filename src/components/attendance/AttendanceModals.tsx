import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  formatAttendanceTime,
  formatDistanceMeters,
  formatShiftThreshold,
  type AttendanceRecord,
  type AttendanceSettings,
} from '@/lib/attendanceUtils';

export type AttendanceProfile = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
};

// ============================================================================
// AUDITABLE ATTENDANCE CORRECTION MODAL
// ============================================================================

export function AttendanceCorrectionModal({
  target,
  settings,
  onClose,
  onSuccess,
}: {
  target: { record?: AttendanceRecord; profile: AttendanceProfile; date: string };
  settings: AttendanceSettings | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { record, profile, date } = target;
  const isEditing = !!record;

  const [status, setStatus] = useState<AttendanceRecord['status']>(record?.status || 'present');
  const [checkInTime, setCheckInTime] = useState<string>(() => {
    if (!record?.check_in_time) return '09:30';
    const d = new Date(record.check_in_time);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  });
  const [checkOutTime, setCheckOutTime] = useState<string>(() => {
    if (!record?.check_out_time) return '';
    const d = new Date(record.check_out_time);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  });
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [loading, onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 5) {
      setError('A detailed correction reason (minimum 5 characters) is mandatory for audit trail compliance.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      // Build ISO timestamps in UTC corresponding to the date and time in Asia/Kolkata
      let checkInIso: string | null = null;
      let checkOutIso: string | null = null;

      if (checkInTime) {
        checkInIso = new Date(`${date}T${checkInTime}:00+05:30`).toISOString();
      }
      if (checkOutTime) {
        checkOutIso = new Date(`${date}T${checkOutTime}:00+05:30`).toISOString();
      }

      if (isEditing && record) {
        const { error: rpcError } = await supabase.rpc('admin_correct_attendance', {
          p_record_id: record.id,
          p_status: status,
          p_check_in_time: checkInIso,
          p_check_out_time: checkOutIso,
          p_reason: reason.trim(),
        });
        if (rpcError) throw rpcError;
      } else {
        const { error: rpcError } = await supabase.rpc('admin_create_attendance_record', {
          p_employee_id: profile.id,
          p_attendance_date: date,
          p_status: status,
          p_check_in_time: checkInIso,
          p_check_out_time: checkOutIso,
          p_reason: reason.trim(),
        });
        if (rpcError) throw rpcError;
      }

      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Failed to apply attendance adjustment.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="crm-att-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <section
        className="crm-att-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? 'Adjust Attendance' : 'Mark Manual Attendance'}
      >
        <div className="crm-att-modal-header">
          <div>
            <p className="crm-att-modal-eyebrow">Audited Correction</p>
            <h2 className="crm-att-modal-title">
              {isEditing ? 'Adjust Attendance' : 'Mark Manual Attendance'}
            </h2>
            <p className="crm-att-modal-subtitle">
              Employee: <strong>{profile.full_name}</strong> · Date: <strong>{date}</strong>
            </p>
          </div>
          <button
            type="button"
            className="crm-att-modal-close"
            onClick={onClose}
            disabled={loading}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="crm-att-modal-notice">
          <strong>Immutable Audit Trail:</strong> Original GPS coordinates, distances, and server timestamps are permanently retained in the audit history.
        </div>

        {record && (
          <div className="crm-att-modal-evidence">
            <div className="crm-att-modal-evidence-title">Recorded Evidence</div>
            <div className="crm-att-modal-evidence-grid">
              <div>Original Check-In: <strong>{formatAttendanceTime(record.check_in_time)}</strong></div>
              <div>Original Check-Out: <strong>{formatAttendanceTime(record.check_out_time)}</strong></div>
              <div>Office Distance: <strong>{formatDistanceMeters(record.check_in_distance_meters)}</strong></div>
              <div>GPS Accuracy: <strong>±{Math.round(record.check_in_accuracy || 0)}m</strong></div>
            </div>
          </div>
        )}

        <form className="crm-att-modal-form" onSubmit={handleSubmit}>
          <div className="crm-att-modal-grid">
            <div className="crm-att-modal-field">
              <label>Attendance Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as AttendanceRecord['status'])}
              >
                <option value="present">Present (On Time)</option>
                <option value="late">Late Arrival</option>
                <option value="half_day">Half Day</option>
                <option value="incomplete">Incomplete</option>
                <option value="absent">Absent</option>
              </select>
            </div>

            <div className="crm-att-modal-field">
              <label>Shift Threshold</label>
              <input type="text" disabled value={formatShiftThreshold(settings?.late_threshold_time)} />
            </div>

            <div className="crm-att-modal-field">
              <label>Check-In Time</label>
              <input
                type="time"
                value={checkInTime}
                onChange={(e) => setCheckInTime(e.target.value)}
              />
            </div>

            <div className="crm-att-modal-field">
              <label>Check-Out Time</label>
              <input
                type="time"
                value={checkOutTime}
                onChange={(e) => setCheckOutTime(e.target.value)}
              />
            </div>
          </div>

          <div className="crm-att-modal-field">
            <label>
              Correction Reason <span className="crm-att-modal-required">*</span>
            </label>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Approved on-duty client visit; GPS device malfunction verified in person..."
            />
            <span className="crm-att-modal-hint">Minimum 5 characters. Stored permanently in audit log.</span>
          </div>

          {error && (
            <div className="crm-att-modal-error" role="alert">
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          <div className="crm-att-modal-footer">
            <button
              type="button"
              className="crm-attendance-secondary-btn"
              onClick={onClose}
              disabled={loading}
            >
              Cancel
            </button>
            <button type="submit" className="crm-attendance-primary-btn" disabled={loading}>
              {loading ? 'Saving Correction…' : 'Save Correction'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

// ============================================================================
// OFFICE & GEOFENCE SETTINGS MODAL
// ============================================================================

export function AttendanceSettingsModal({
  settings,
  onClose,
  onSuccess,
}: {
  settings: AttendanceSettings | null;
  onClose: () => void;
  onSuccess: (updated: AttendanceSettings) => void;
}) {
  const [address, setAddress] = useState(
    settings?.office_address ||
      '2/116, Daya Sadan Main Road, Pallavan Nagar, Koyambedu, Chennai, Tamil Nadu 600107, India',
  );
  const [lat, setLat] = useState(settings?.office_lat?.toString() || '13.0693169');
  const [lng, setLng] = useState(settings?.office_lng?.toString() || '80.1814571');
  const [radius, setRadius] = useState(settings?.geofence_radius_meters?.toString() || '100');
  const [timezone, setTimezone] = useState(settings?.timezone || 'Asia/Kolkata');
  const [lateTime, setLateTime] = useState(settings?.late_threshold_time || '10:00:00');
  const [maxAccuracy, setMaxAccuracy] = useState(settings?.max_gps_accuracy_meters?.toString() || '150');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [loading, onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const parsedLat = parseFloat(lat);
      const parsedLng = parseFloat(lng);
      const parsedRadius = parseInt(radius, 10);
      const parsedMaxAccuracy = parseFloat(maxAccuracy);

      if (isNaN(parsedLat) || parsedLat < -90 || parsedLat > 90) throw new Error('Invalid latitude.');
      if (isNaN(parsedLng) || parsedLng < -180 || parsedLng > 180) throw new Error('Invalid longitude.');
      if (isNaN(parsedRadius) || parsedRadius < 10) throw new Error('Geofence radius must be at least 10 metres.');
      if (isNaN(parsedMaxAccuracy) || parsedMaxAccuracy < 10) throw new Error('Max accuracy threshold must be at least 10 metres.');

      const payload = {
        office_address: address.trim(),
        office_lat: parsedLat,
        office_lng: parsedLng,
        geofence_radius_meters: parsedRadius,
        timezone: timezone.trim(),
        late_threshold_time: lateTime,
        max_gps_accuracy_meters: parsedMaxAccuracy,
        updated_at: new Date().toISOString(),
      };

      const { data, error: updateError } = await supabase
        .from('attendance_settings')
        .update(payload)
        .eq('id', 'default')
        .select()
        .single();

      if (updateError) throw updateError;
      onSuccess(data);
    } catch (err: any) {
      setError(err.message || 'Failed to save office settings.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="crm-att-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <section
        className="crm-att-modal wide"
        role="dialog"
        aria-modal="true"
        aria-label="Office Geofence Settings"
      >
        <div className="crm-att-modal-header">
          <div>
            <p className="crm-att-modal-eyebrow">Location &amp; Policy</p>
            <h2 className="crm-att-modal-title">Office Geofence Settings</h2>
            <p className="crm-att-modal-subtitle">
              These parameters are stored securely in Supabase and enforced server-side on all check-ins.
            </p>
          </div>
          <button
            type="button"
            className="crm-att-modal-close"
            onClick={onClose}
            disabled={loading}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form className="crm-att-modal-form" onSubmit={handleSubmit}>
          <div className="crm-att-modal-field">
            <label>Registered Office Address</label>
            <input
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>

          <div className="crm-att-modal-grid">
            <div className="crm-att-modal-field">
              <label>Latitude</label>
              <input
                type="number"
                step="any"
                required
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </div>

            <div className="crm-att-modal-field">
              <label>Longitude</label>
              <input
                type="number"
                step="any"
                required
                value={lng}
                onChange={(e) => setLng(e.target.value)}
              />
            </div>

            <div className="crm-att-modal-field">
              <label>Geofence Radius (metres)</label>
              <input
                type="number"
                min="10"
                max="5000"
                required
                value={radius}
                onChange={(e) => setRadius(e.target.value)}
              />
              <span className="crm-att-modal-hint">Standard: 100 metres</span>
            </div>

            <div className="crm-att-modal-field">
              <label>Late Arrival Threshold</label>
              <input
                type="time"
                step="1"
                required
                value={lateTime.slice(0, 5)}
                onChange={(e) => setLateTime(`${e.target.value}:00`)}
              />
              <span className="crm-att-modal-hint">Default: 10:00 AM IST</span>
            </div>

            <div className="crm-att-modal-field">
              <label>Timezone</label>
              <input
                type="text"
                required
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
              />
              <span className="crm-att-modal-hint">Default: Asia/Kolkata</span>
            </div>

            <div className="crm-att-modal-field">
              <label>Max GPS Accuracy (metres)</label>
              <input
                type="number"
                min="20"
                max="1000"
                required
                value={maxAccuracy}
                onChange={(e) => setMaxAccuracy(e.target.value)}
              />
              <span className="crm-att-modal-hint">Rejects readings worse than ±150m</span>
            </div>
          </div>

          {error && (
            <div className="crm-att-modal-error" role="alert">
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          <div className="crm-att-modal-footer">
            <button
              type="button"
              className="crm-attendance-secondary-btn"
              onClick={onClose}
              disabled={loading}
            >
              Cancel
            </button>
            <button type="submit" className="crm-attendance-primary-btn" disabled={loading}>
              {loading ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

// ============================================================================
// MANUAL ATTENDANCE ENTRY MODAL
// ============================================================================

export function AttendanceManualEntryModal({
  profiles,
  defaultDate,
  onClose,
  onSuccess,
}: {
  profiles: AttendanceProfile[];
  defaultDate: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const selectableProfiles = useMemo(
    () => profiles.filter((p) => p.is_active && p.role !== 'admin'),
    [profiles],
  );
  const [employeeId, setEmployeeId] = useState(selectableProfiles[0]?.id || '');
  const [date, setDate] = useState(defaultDate);
  const [status, setStatus] = useState<AttendanceRecord['status']>('present');
  const [checkInTime, setCheckInTime] = useState('09:30');
  const [checkOutTime, setCheckOutTime] = useState('18:00');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [loading, onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!employeeId) {
      setError('Please select an employee.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('A detailed reason (minimum 5 characters) is required.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      let checkInIso: string | null = null;
      let checkOutIso: string | null = null;
      if (checkInTime) {
        checkInIso = new Date(`${date}T${checkInTime}:00+05:30`).toISOString();
      }
      if (checkOutTime) {
        checkOutIso = new Date(`${date}T${checkOutTime}:00+05:30`).toISOString();
      }

      const { error: rpcError } = await supabase.rpc('admin_create_attendance_record', {
        p_employee_id: employeeId,
        p_attendance_date: date,
        p_status: status,
        p_check_in_time: checkInIso,
        p_check_out_time: checkOutIso,
        p_reason: reason.trim(),
      });

      if (rpcError) throw rpcError;
      onSuccess();
    } catch (err: any) {
      setError(err.message || 'Failed to create manual attendance entry.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="crm-att-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <section
        className="crm-att-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Record Manual Attendance"
      >
        <div className="crm-att-modal-header">
          <div>
            <p className="crm-att-modal-eyebrow">Manual Override</p>
            <h2 className="crm-att-modal-title">Record Manual Attendance</h2>
            <p className="crm-att-modal-subtitle">
              Create an attendance record for staff on approved leave, client site visit, or missing device entry.
            </p>
          </div>
          <button
            type="button"
            className="crm-att-modal-close"
            onClick={onClose}
            disabled={loading}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form className="crm-att-modal-form" onSubmit={handleSubmit}>
          <div className="crm-att-modal-field">
            <label>Employee</label>
            <select
              required
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
            >
              {selectableProfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name} ({p.role.split('_').join(' ')}) — {p.email}
                </option>
              ))}
            </select>
          </div>

          <div className="crm-att-modal-grid">
            <div className="crm-att-modal-field">
              <label>Attendance Date</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>

            <div className="crm-att-modal-field">
              <label>Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as AttendanceRecord['status'])}
              >
                <option value="present">Present (On Time)</option>
                <option value="late">Late Arrival</option>
                <option value="half_day">Half Day</option>
                <option value="absent">Absent</option>
              </select>
            </div>

            <div className="crm-att-modal-field">
              <label>Check-In Time</label>
              <input
                type="time"
                value={checkInTime}
                onChange={(e) => setCheckInTime(e.target.value)}
              />
            </div>

            <div className="crm-att-modal-field">
              <label>Check-Out Time</label>
              <input
                type="time"
                value={checkOutTime}
                onChange={(e) => setCheckOutTime(e.target.value)}
              />
            </div>
          </div>

          <div className="crm-att-modal-field">
            <label>
              Reason for Manual Entry <span className="crm-att-modal-required">*</span>
            </label>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Employee visited client on-site in Guindy with director approval..."
            />
          </div>

          {error && (
            <div className="crm-att-modal-error" role="alert">
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          <div className="crm-att-modal-footer">
            <button
              type="button"
              className="crm-attendance-secondary-btn"
              onClick={onClose}
              disabled={loading}
            >
              Cancel
            </button>
            <button type="submit" className="crm-attendance-primary-btn" disabled={loading}>
              {loading ? 'Creating Entry…' : 'Record Entry'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
