export type AttendanceSettings = {
  id: string;
  office_address: string;
  office_lat: number;
  office_lng: number;
  geofence_radius_meters: number;
  timezone: string;
  late_threshold_time: string;
  max_gps_accuracy_meters: number;
  updated_at?: string;
  updated_by?: string | null;
};

export type AttendanceRecord = {
  id: string;
  profile_id: string;
  attendance_date: string;
  check_in_time: string | null;
  check_in_lat: number | null;
  check_in_lng: number | null;
  check_in_accuracy: number | null;
  check_in_distance_meters: number | null;
  check_out_time: string | null;
  check_out_lat: number | null;
  check_out_lng: number | null;
  check_out_accuracy: number | null;
  check_out_distance_meters: number | null;
  status: 'present' | 'late' | 'incomplete' | 'absent' | 'half_day';
  verification_status: 'verified' | 'flagged' | 'rejected' | 'manual_override';
  verification_notes?: string | null;
  is_corrected: boolean;
  corrected_by?: string | null;
  corrected_at?: string | null;
  correction_reason?: string | null;
  original_data?: any[] | null;
  created_at: string;
  updated_at: string;
};

export function formatDateInTimeZone(date: Date, timeZone = 'Asia/Kolkata'): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

export function getTodayDateString(timeZone = 'Asia/Kolkata'): string {
  return formatDateInTimeZone(new Date(), timeZone);
}

export function getYesterdayDateString(timeZone = 'Asia/Kolkata'): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return formatDateInTimeZone(d, timeZone);
}

export function shiftDateString(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function formatAttendanceTime(isoString: string | null | undefined, timeZone = 'Asia/Kolkata'): string {
  if (!isoString) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return '—';
  }
}

export function formatDistanceMeters(meters: number | null | undefined): string {
  if (meters == null || isNaN(meters)) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

export function calculateWorkDuration(checkIn: string | null | undefined, checkOut: string | null | undefined): string {
  if (!checkIn) return '—';
  const start = new Date(checkIn).getTime();
  const end = checkOut ? new Date(checkOut).getTime() : Date.now();
  if (isNaN(start) || isNaN(end) || end <= start) return '—';
  const diffMs = end - start;
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${mins}m`;
}

export function formatShiftThreshold(timeStr: string | null | undefined): string {
  if (!timeStr) return '10:00 AM IST';
  const clean = timeStr.trim();
  const [hStr, mStr] = clean.split(':');
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr || '0', 10);
  if (isNaN(h)) return '10:00 AM IST';
  const period = h >= 12 ? 'PM' : 'AM';
  const displayH = h % 12 === 0 ? 12 : h % 12;
  const displayM = m.toString().padStart(2, '0');
  return `${displayH}:${displayM} ${period} IST`;
}

export function calculateClientDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 0;
  const r = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(r * c * 10) / 10;
}
