import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Ban,
  Bell,
  Building2,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CirclePlus,
  Clock,
  Clock3,
  Copy,
  Crosshair,
  Edit2,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Globe,
  History,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  MoreHorizontal,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  Plus,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Target,
  Trash2,
  TrendingUp,
  Upload,
  UserCheck,
  UserRound,
  UserPlus,
  UsersRound,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { TEAMBOARD_URL } from '@/config/externalApps';
import { performLocalSignOut } from '@/lib/authSignOut';
import {
  cleanAuthCallbackUrl,
  inspectAuthCallbackLocation,
  shouldRouteToSetPassword,
} from '@/lib/authInvite';
import { type LeadQuickFilter } from '@/lib/leadFilters';
import {
  executeInlineLeadStatusUpdate,
  requiresLinkedClientStatusChangeConfirmation,
  type InlineLeadStatus,
} from '@/lib/leadStatusActions';
import {
  mergeSyncedEditableNotes,
  reconstructLegacyNotes,
  resolveLeadMetaResponses,
  type LegacyMetaNotesExtraction,
  type MetaFormResponsesData,
} from '@/lib/metaFormResponses';
import {
  normalizeWebsiteAttribution,
  type WebsiteAttributionData,
} from '@/lib/websiteAttribution';
import { DashboardView } from '@/components/dashboard/DashboardView';
import { LeadsView } from '@/components/leads/LeadsView';
import { UnqualifiedLeadsView } from '@/components/leads/UnqualifiedLeadsView';
import { DeletedLeadsView } from '@/components/leads/DeletedLeadsView';
import {
  buildClientNotesFromLead,
  isValidLeadNoteContent,
  type LeadNote,
} from '@/lib/leadNotes';
import { LeadNotesTimeline } from '@/components/leads/LeadNotesTimeline';
import { CallWorkflowModal } from '@/components/leads/CallWorkflowModal';
import { ClientsView } from '@/components/clients/ClientsView';
import { ClientCreateModal, ClientDetailModal } from '@/components/clients/ClientModals';
import { AttendanceView } from '@/components/attendance/AttendanceView';
import { TeamView } from '@/components/team/TeamView';
import { SettingsView } from '@/components/settings/SettingsView';
import { FinanceView } from '@/components/finance/FinanceView';
import {
  calculateClientDistanceMeters,
  calculateWorkDuration,
  formatAttendanceTime,
  formatDistanceMeters,
  formatShiftThreshold,
  getTodayDateString,
  type AttendanceRecord,
  type AttendanceSettings,
} from '@/lib/attendanceUtils';

type SalesSpecialization = 'performance_marketing' | 'personal_branding';
type SalespersonSpecialization = SalesSpecialization | 'both';
const salesSpecializations: { id: SalesSpecialization; label: string }[] = [
  { id: 'performance_marketing', label: 'Performance Marketing' },
  { id: 'personal_branding', label: 'Personal Branding' },
];
const specializationLabels: Record<SalesSpecialization, string> = {
  performance_marketing: 'Performance Marketing',
  personal_branding: 'Personal Branding',
};
const salespersonSpecializations: { id: SalespersonSpecialization; label: string }[] = [
  { id: 'performance_marketing', label: 'Performance Marketing' },
  { id: 'personal_branding', label: 'Personal Branding' },
  { id: 'both', label: 'Both (PM & PB)' },
];
const salespersonSpecializationLabels: Record<SalespersonSpecialization, string> = {
  performance_marketing: 'Performance Marketing',
  personal_branding: 'Personal Branding',
  both: 'Both (PM & PB)',
};

type Profile = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  specialization?: SalespersonSpecialization | null;
};

type Lead = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  source: 'Meta Ads' | 'Referral' | 'Phone Call' | 'Website' | 'Other';
  service: string;
  assigned_to: string | null;
  status: 'new' | 'contacted' | 'follow_up' | 'converted' | 'lost' | 'unqualified';
  follow_up_date: string | null;
  next_follow_up_at: string | null;
  qualification_status: 'qualified' | 'unqualified' | null;
  unqualified_reason: string | null;
  unqualified_notes: string | null;
  unqualified_at: string | null;
  unqualified_by: string | null;
  notes: string;
  received_at: string;
  created_at: string;
  updated_at: string;
  meta_lead_id?: string | null;
  meta_form_responses?: MetaFormResponsesData | null;
  idempotency_key?: string | null;
  website_metadata?: WebsiteAttributionData | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
};

type LeadCallLog = {
  id: string;
  lead_id: string;
  salesperson_id: string;
  interaction_type: 'outgoing' | 'incoming';
  attempt_number: number | null;
  call_result: 'attended' | 'not_attended';
  call_outcome: 'attended' | 'signal_problem' | 'full_ring';
  qualification_result: 'qualified' | 'unqualified' | null;
  response: string | null;
  unqualified_reason: string | null;
  unqualified_notes: string | null;
  scheduled_follow_up_at: string | null;
  follow_up_status: 'pending' | 'completed' | 'cancelled' | 'superseded' | null;
  notes: string;
  created_at: string;
};

type Client = {
  id: string;
  name: string;
  company_name: string | null;
  phone: string;
  email: string | null;
  service: string;
  source: 'Meta Ads' | 'Referral' | 'Phone Call' | 'Website' | 'Other';
  assigned_to: string | null;
  status: 'active' | 'onboarding' | 'paused' | 'churned';
  lead_id: string | null;
  notes: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type Page = 'dashboard' | 'leads' | 'clients' | 'attendance' | 'finance' | 'team' | 'settings' | 'deleted_leads' | 'unqualified_leads';
type LeadForm = Omit<Lead, 'id' | 'created_at' | 'updated_at' | 'received_at' | 'meta_lead_id' | 'meta_form_responses' | 'idempotency_key' | 'website_metadata' | 'deleted_at' | 'deleted_by' | 'next_follow_up_at' | 'qualification_status' | 'unqualified_reason' | 'unqualified_notes' | 'unqualified_at' | 'unqualified_by'>;
type ClientForm = Omit<Client, 'id' | 'created_by' | 'created_at' | 'updated_at' | 'lead_id'>;

const emptyForm: LeadForm = { name: '', phone: '', email: '', source: 'Other', service: '', assigned_to: null, status: 'new', follow_up_date: null, notes: '' };
const emptyClientForm: ClientForm = { name: '', company_name: '', phone: '', email: '', source: 'Other', service: '', assigned_to: null, status: 'active', notes: '' };
const statuses: Lead['status'][] = ['new', 'contacted', 'follow_up', 'converted', 'lost', 'unqualified'];
const clientStatuses: Client['status'][] = ['active', 'onboarding', 'paused', 'churned'];
const clientStatusLabels: Record<Client['status'], string> = { active: 'Active', onboarding: 'Onboarding', paused: 'Paused', churned: 'Churned' };
const sources = ['All sources', 'Meta Ads', 'Referral', 'Phone Call', 'Website', 'Other'] as const;
const clientStatusOptions = ['All status', 'active', 'onboarding', 'paused', 'churned'] as const;

const unqualifiedReasonOptions = [
  'Budget too low / Price issue',
  'Not interested',
  'Looking for different service / Not a fit',
  'Wrong number / Invalid contact',
  'Competitor / Spam',
  'Other',
];

const navItems: { id: Page; label: string; icon: typeof LayoutDashboard; adminOnly?: boolean }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Target },
  { id: 'clients', label: 'Clients', icon: UsersRound },
  { id: 'attendance', label: 'Attendance', icon: UserCheck, adminOnly: true },
  { id: 'finance', label: 'Finance', icon: Tag, adminOnly: true },
  { id: 'team', label: 'Team', icon: UserRound, adminOnly: true },
  { id: 'settings', label: 'Settings', icon: Settings, adminOnly: true },
];

function friendlyError() { return 'Something went wrong. Please try again.'; }

// Frontend duplicate warning uses a 7-day default window (webhook supports MANUAL_ENRICH_WINDOW_DAYS, defaulting to 7).
const DEFAULT_MANUAL_ENRICH_WINDOW_DAYS = 7;
const MIN_STANDARD_PHONE_DIGITS = 10;
const MIN_EXPLICIT_INTL_PHONE_DIGITS = 8;
const MAX_E164_PHONE_DIGITS = 15;
const TERMINAL_LEAD_STATUSES = new Set(['converted', 'lost', 'unqualified']);

type CanonicalService =
  | { kind: 'performance_marketing' }
  | { kind: 'personal_branding' }
  | { kind: 'both' }
  | { kind: 'unspecified' }
  | { kind: 'custom'; value: string };

type LeadSaveResult =
  | { status: 'saved' }
  | { status: 'duplicate_warning'; matches: Lead[] };

function normalizeLeadName(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeLeadPhone(value: string): string {
  const trimmed = value.trim();
  let digits = trimmed.replace(/\D/g, '');
  // Normalize international '00' dialing prefix (e.g. 0091..., 00971...)
  if (trimmed.startsWith('00') && digits.startsWith('00') && digits.length > 2) {
    digits = digits.slice(2);
  }
  // Treat Indian +91 / 0091 prefix (12 digits) or leading-zero local (11 digits) as 10-digit local number,
  // while preserving legitimate international numbers intact.
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

function isMatchablePhone(rawValue: string, normalizedDigits: string): boolean {
  if (!normalizedDigits || normalizedDigits.length > MAX_E164_PHONE_DIGITS) {
    return false;
  }
  if (normalizedDigits.length >= MIN_STANDARD_PHONE_DIGITS) {
    return true;
  }
  // Only allow 8-9 digit international numbers with an explicit '+' or '00' prefix.
  // Never allow bare 7-digit partial phone numbers to qualify as identity matches.
  const trimmed = rawValue.trim();
  const hasExplicitIntlPrefix = trimmed.startsWith('+') || trimmed.startsWith('00');
  return hasExplicitIntlPrefix && normalizedDigits.length >= MIN_EXPLICIT_INTL_PHONE_DIGITS;
}

function isEligibleEnrichmentStatus(status?: string | null): boolean {
  const clean = (status || '').trim().toLowerCase();
  return clean.length > 0 && !TERMINAL_LEAD_STATUSES.has(clean);
}

function isWithinEnrichmentWindow(
  candidateTimestamp?: string | null,
  incomingTimestamp?: string | null,
  windowDays = DEFAULT_MANUAL_ENRICH_WINDOW_DAYS,
): boolean {
  if (!candidateTimestamp || !incomingTimestamp) return false;
  const candidateMs = new Date(candidateTimestamp).getTime();
  const incomingMs = new Date(incomingTimestamp).getTime();
  if (Number.isNaN(candidateMs) || Number.isNaN(incomingMs)) return false;
  const windowMs = windowDays * 24 * 60 * 60 * 1000;
  return Math.abs(candidateMs - incomingMs) <= windowMs;
}

function normalizeCanonicalService(raw?: string | null): CanonicalService {
  const clean = (raw || '').normalize('NFKC').trim().toLowerCase();
  const primary = clean.split('|')[0].trim();
  const token = primary.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

  if (
    !token ||
    token === 'not specified' ||
    token === 'meta form lead' ||
    token === 'meta lead' ||
    token === 'n/a' ||
    token === 'none'
  ) {
    return { kind: 'unspecified' };
  }

  if (
    token === 'both' ||
    token === 'pm and pb' ||
    token === 'pb and pm' ||
    token === 'performance marketing and personal branding'
  ) {
    return { kind: 'both' };
  }

  if (
    token === 'performance marketing' ||
    token === 'rap' ||
    token === 'rap program' ||
    token.startsWith('rap ') ||
    token === 'pm'
  ) {
    return { kind: 'performance_marketing' };
  }

  if (
    token === 'personal branding' ||
    token === 'pb' ||
    token === 'pb program' ||
    token.startsWith('pb ')
  ) {
    return { kind: 'personal_branding' };
  }

  return { kind: 'custom', value: token };
}

function areServicesCompatible(
  existingService: CanonicalService,
  incomingService: CanonicalService,
): boolean {
  if (existingService.kind === 'unspecified' || incomingService.kind === 'unspecified') {
    return true;
  }
  if (existingService.kind === 'both') {
    return (
      incomingService.kind === 'performance_marketing' ||
      incomingService.kind === 'personal_branding' ||
      incomingService.kind === 'both'
    );
  }
  if (incomingService.kind === 'both') {
    return (
      existingService.kind === 'performance_marketing' ||
      existingService.kind === 'personal_branding'
    );
  }
  if (existingService.kind !== incomingService.kind) {
    return false;
  }
  if (existingService.kind === 'custom' && incomingService.kind === 'custom') {
    return existingService.value === incomingService.value;
  }
  return true;
}

function statusLabel(status: Lead['status']) {
  if (status === 'follow_up') return 'Follow-up';
  if (status === 'unqualified') return 'Unqualified';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function clientStatusLabel(status: Client['status']) { return clientStatusLabels[status]; }
function formatReceived(value: string) { return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' }).format(new Date(value)); }

function getLocalTodayDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isReceivedToday(isoString: string): boolean {
  if (!isoString) return false;
  const d = new Date(isoString);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}` === getLocalTodayDate();
}

function formatFollowUpTime(isoString: string | null, dateOnly?: string | null): string {
  if (!isoString && !dateOnly) return 'None';
  if (isoString) {
    const date = new Date(isoString);
    const localToday = getLocalTodayDate();
    const datePart = date.toLocaleDateString('en-CA');
    const timeStr = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true });

    if (datePart === localToday) {
      return `Today at ${timeStr}`;
    }

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (datePart === tomorrow.toLocaleDateString('en-CA')) {
      return `Tomorrow at ${timeStr}`;
    }

    return `${date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} at ${timeStr}`;
  }

  // Fallback to legacy date-only string
  const parts = dateOnly!.split('-');
  if (parts.length === 3) {
    if (dateOnly === getLocalTodayDate()) return 'Today';
    return `${parts[2]}/${parts[1]}`;
  }
  return dateOnly!;
}

function isFollowUpDue(lead: Lead): boolean {
  if (['converted', 'lost', 'unqualified'].includes(lead.status)) return false;
  if (lead.qualification_status === 'unqualified') return false;
  if (lead.deleted_at) return false;

  if (lead.next_follow_up_at) {
    return new Date(lead.next_follow_up_at).getTime() <= Date.now();
  }
  if (lead.follow_up_date) {
    return lead.follow_up_date <= getLocalTodayDate();
  }
  return false;
}

type AuthView = 'loading' | 'login' | 'set_password' | 'invite_error' | 'workspace';

// Capture invite/recovery URL fragment synchronously before Supabase clears window.location.hash.
const INITIAL_AUTH_CALLBACK =
  typeof window !== 'undefined'
    ? inspectAuthCallbackLocation(window.location)
    : { isInviteError: false, isInviteCallback: false, isRecoveryCallback: false };

function App() {
  const [view, setView] = useState<AuthView>('loading');
  const [session, setSession] = useState<Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session']>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authError, setAuthError] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [agencyBranding, setAgencyBranding] = useState<{ agency_name: string; logo_url: string | null }>({
    agency_name: 'Taha Media',
    logo_url: null,
  });

  const loadAgencyBranding = async () => {
    try {
      const { data } = await supabase
        .from('agency_settings')
        .select('agency_name, logo_url')
        .eq('id', 'default')
        .maybeSingle();
      if (data) {
        setAgencyBranding({
          agency_name: data.agency_name || 'Taha Media',
          logo_url: data.logo_url || null,
        });
      }
    } catch {
      // Sensible default fallback
    }
  };

  useEffect(() => {
    loadAgencyBranding();
  }, []);

  const authEpochRef = useRef(0);
  const pendingInviteRef = useRef(INITIAL_AUTH_CALLBACK.isInviteCallback);

  const resetLocalAuthState = (nextError = '') => {
    authEpochRef.current += 1;
    pendingInviteRef.current = false;
    setSession(null);
    setProfile(null);
    setAuthError(nextError);
    setView('login');
  };

  const handlePasswordSetupComplete = () => {
    pendingInviteRef.current = false;
    cleanAuthCallbackUrl();
    setView(session ? 'loading' : 'login');
  };

  const handleSignOut = async () => {
    await performLocalSignOut({
      authClient: supabase.auth,
      supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
      onLocalStateCleared: () => resetLocalAuthState(''),
    });
  };

  useEffect(() => {
    let mounted = true;
    const liveCallback = inspectAuthCallbackLocation(window.location);
    if (INITIAL_AUTH_CALLBACK.isInviteError || liveCallback.isInviteError) {
      pendingInviteRef.current = false;
      setView('invite_error');
      return;
    }

    if (liveCallback.isInviteCallback) {
      pendingInviteRef.current = true;
    }

    const initialEpoch = authEpochRef.current;

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted || authEpochRef.current !== initialEpoch) return;
      if (
        shouldRouteToSetPassword({
          authEvent: 'INITIAL_SESSION',
          hasSession: Boolean(data.session),
          pendingInvite: pendingInviteRef.current,
        })
      ) {
        pendingInviteRef.current = false;
        setSession(data.session);
        setInviteEmail(data.session?.user?.email ?? '');
        setView('set_password');
        return;
      }
      setSession(data.session);
      if (!data.session) {
        setProfile(null);
        setView('login');
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      authEpochRef.current += 1;
      if (
        shouldRouteToSetPassword({
          authEvent: event,
          hasSession: Boolean(nextSession),
          pendingInvite: pendingInviteRef.current,
        })
      ) {
        pendingInviteRef.current = false;
        setSession(nextSession);
        setInviteEmail(nextSession?.user?.email ?? '');
        setView('set_password');
      } else if (event === 'SIGNED_OUT') {
        pendingInviteRef.current = false;
        setSession(null);
        setProfile(null);
        setView('login');
      } else {
        setSession(nextSession);
      }
    });

    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (view === 'set_password' || view === 'invite_error') return;
    if (!session) { setProfile(null); setView('login'); return; }
    let cancelled = false;
    const lookupEpoch = authEpochRef.current;

    supabase
      .from('profiles')
      .select('id, email, full_name, role, is_active, specialization')
      .eq('id', session.user.id)
      .maybeSingle()
      .then(async ({ data, error }) => {
        if (cancelled || authEpochRef.current !== lookupEpoch) return;
        if (error || !data || !data.is_active) {
          const message = data && !data.is_active
            ? 'This account has been deactivated. Please contact your administrator.'
            : 'This account does not have workspace access. Contact your administrator.';
          setAuthError(message);
          await performLocalSignOut({
            authClient: supabase.auth,
            supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
            onLocalStateCleared: () => resetLocalAuthState(message),
          });
        } else {
          setProfile(data as Profile);
          setView('workspace');
        }
      });

    return () => { cancelled = true; };
  }, [session, view]);

  if (view === 'loading') return <div className="loading-screen"><div className="loading-mark">T</div><span>Loading workspace</span></div>;
  if (view === 'set_password') return <SetPassword email={inviteEmail} onDone={handlePasswordSetupComplete} agencyBranding={agencyBranding} />;
  if (view === 'invite_error') return <InviteError agencyBranding={agencyBranding} />;
  if (view === 'login' || !session || !profile) return <Login error={authError} onError={setAuthError} onBeforeSignIn={() => { pendingInviteRef.current = false; }} agencyBranding={agencyBranding} />;
  return <Workspace profile={profile} agencyBranding={agencyBranding} onAgencyBrandingChange={setAgencyBranding} onSignOut={handleSignOut} />;
}

function Login({ error, onError, onBeforeSignIn, agencyBranding }: { error: string; onError: (message: string) => void; onBeforeSignIn?: () => void; agencyBranding: { agency_name: string; logo_url: string | null } }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setLoading(true); onError('');
    onBeforeSignIn?.();
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    if (signInError) {
      const msg = signInError.message.toLowerCase();
      if (msg.includes('banned') || msg.includes('deactivated') || msg.includes('disabled')) {
        onError('This account has been deactivated. Please contact your administrator.');
      } else {
        onError('The email or password is not correct. Please try again.');
      }
    }
    setLoading(false);
  };
  return <main className="login-page">
    <header className="login-header"><img src={agencyBranding.logo_url || '/taha_logo.png'} alt={agencyBranding.agency_name} /><span>Internal access</span></header>
    <div className="login-rule" />
    <section className="login-intro"><p className="eyebrow">{agencyBranding.agency_name} / 01</p><h1>Your workspace.<br /><em>Your access.</em></h1><span className="lime-line" /></section>
    <form className="login-form" onSubmit={submit}>
      <div className="form-heading"><span>Sign in</span><ShieldCheck size={18} /></div>
      <label>Email address<input type="email" placeholder="Enter your email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
      <label>Password<div className="password-field"><input type={showPassword ? 'text' : 'password'} placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div></label>
      <div className="login-meta"><span>Secure internal workspace</span><button type="button" onClick={() => onError('Please contact your administrator to reset your password.')}>Forgot password? Contact admin</button></div>
      {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}
      <button className="lime-button login-button" disabled={loading}>{loading ? 'Checking access…' : <>Log in <ArrowUpRight size={18} /></>}</button>
      <div className="login-secondary-link-wrap">
        <a
          className="login-teamboard-link"
          href={TEAMBOARD_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open Teamboard, our team task app, in a new tab"
        >
          <span>Open Teamboard</span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </div>
    </form>
    <footer className="login-footer"><span>{agencyBranding.agency_name}</span><span>01 / Access</span></footer>
  </main>;
}

function SetPassword({ email, onDone, agencyBranding }: { email: string; onDone: () => void; agencyBranding?: { agency_name: string; logo_url: string | null } }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return; }
    if (password !== confirm) { setError('Passwords do not match.'); return; }
    setLoading(true); setError('');
    const { error: updateError } = await supabase.auth.updateUser({ password });
    setLoading(false);
    if (updateError) {
      const msg = updateError.message.toLowerCase();
      setError(msg.includes('expired') || msg.includes('invalid') || msg.includes('token')
        ? 'This invitation link has expired or is invalid. Please ask your administrator to send a new invitation.'
        : updateError.message);
      return;
    }
    cleanAuthCallbackUrl();
    setDone(true);
  };

  const agencyName = agencyBranding?.agency_name || 'Taha Media';
  const logoSrc = agencyBranding?.logo_url || '/taha_logo.png';

  if (done) {
    return <main className="login-page">
      <header className="login-header"><img src={logoSrc} alt={agencyName} /><span>Internal access</span></header>
      <div className="login-rule" />
      <section className="login-intro"><p className="eyebrow">{agencyName} / 01</p><h1>Password set.<br /><em>You're ready.</em></h1><span className="lime-line" /></section>
      <div className="login-form">
        <div className="form-heading"><span>All set</span><Check size={18} /></div>
        <p className="auth-message" style={{ color: 'var(--success, #16a34a)' }}><Check size={16} />Your password has been set. You are ready to access the workspace.</p>
        <button className="lime-button login-button" onClick={onDone}>Continue to workspace <ArrowUpRight size={18} /></button>
      </div>
      <footer className="login-footer"><span>{agencyName}</span><span>01 / Access</span></footer>
    </main>;
  }

  return <main className="login-page">
    <header className="login-header"><img src={logoSrc} alt={agencyName} /><span>Internal access</span></header>
    <div className="login-rule" />
    <section className="login-intro"><p className="eyebrow">{agencyName} / 01</p><h1>Set your<br /><em>password.</em></h1><span className="lime-line" /></section>
    <form className="login-form" onSubmit={submit}>
      <div className="form-heading"><span>Create password</span><ShieldCheck size={18} /></div>
      <p className="auth-message" style={{ color: 'var(--text-muted, #6b7280)' }}><Mail size={16} />{email ? `Welcome, ${email}.` : 'Welcome.'} Choose a password to finish setting up your account.</p>
      <label>Password<div className="password-field"><input type={showPassword ? 'text' : 'password'} placeholder="At least 8 characters" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div></label>
      <label>Confirm password<div className="password-field"><input type={showPassword ? 'text' : 'password'} placeholder="Re-enter your password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required /><button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={19} /> : <Eye size={19} />}</button></div></label>
      {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}
      <button className="lime-button login-button" disabled={loading}>{loading ? 'Saving…' : <>Set password <ArrowUpRight size={18} /></>}</button>
    </form>
    <footer className="login-footer"><span>{agencyName}</span><span>01 / Access</span></footer>
  </main>;
}

function InviteError({ agencyBranding }: { agencyBranding?: { agency_name: string; logo_url: string | null } }) {
  const agencyName = agencyBranding?.agency_name || 'Taha Media';
  const logoSrc = agencyBranding?.logo_url || '/taha_logo.png';
  return <main className="login-page">
    <header className="login-header"><img src={logoSrc} alt={agencyName} /><span>Internal access</span></header>
    <div className="login-rule" />
    <section className="login-intro"><p className="eyebrow">{agencyName} / 01</p><h1>Link<br /><em>expired.</em></h1><span className="lime-line" /></section>
    <div className="login-form">
      <div className="form-heading"><span>Invalid invitation</span><CircleAlert size={18} /></div>
      <p className="auth-message"><CircleAlert size={16} />This invitation link has expired or is no longer valid. Invitation links expire after 24 hours for security.</p>
      <p className="auth-message" style={{ color: 'var(--text-muted, #6b7280)' }}><Mail size={16} />Please ask your workspace administrator to send you a new invitation from the Team management page.</p>
      <a className="lime-button login-button" href={window.location.origin}>Go to sign in <ArrowUpRight size={18} /></a>
    </div>
    <footer className="login-footer"><span>{agencyName}</span><span>01 / Access</span></footer>
  </main>;
}

function Workspace({
  profile,
  agencyBranding,
  onAgencyBrandingChange,
  onSignOut,
}: {
  profile: Profile;
  agencyBranding: { agency_name: string; logo_url: string | null };
  onAgencyBrandingChange: (b: { agency_name: string; logo_url: string | null }) => void;
  onSignOut: () => Promise<void>;
}) {
  const isAdmin = profile.role === 'admin';
  const allowedPages = useMemo<Page[]>(() => (
    isAdmin
      ? ['dashboard', 'leads', 'clients', 'attendance', 'unqualified_leads', 'deleted_leads', 'finance', 'team', 'settings']
      : ['dashboard', 'leads', 'clients']
  ), [isAdmin]);

  const [page, setPage] = useState<Page>('dashboard');
  const [leadQuickFilter, setLeadQuickFilter] = useState<LeadQuickFilter>('all');

  // Direct navigation / state protection guard
  useEffect(() => {
    if (!allowedPages.includes(page)) {
      setPage('dashboard');
    }
  }, [page, allowedPages]);

  const [mobileNav, setMobileNav] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [showAddClient, setShowAddClient] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [startConvertOnOpen, setStartConvertOnOpen] = useState(false);
  const [pendingLinkedStatusRevert, setPendingLinkedStatusRevert] = useState<{
    lead: Lead;
    nextStatus: InlineLeadStatus;
  } | null>(null);
  const [confirmingLinkedRevert, setConfirmingLinkedRevert] = useState(false);
  const [linkedRevertError, setLinkedRevertError] = useState('');

  useEffect(() => {
    if (!pendingLinkedStatusRevert) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !confirmingLinkedRevert) {
        setPendingLinkedStatusRevert(null);
        setLinkedRevertError('');
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [pendingLinkedStatusRevert, confirmingLinkedRevert]);
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [showConverted, setShowConverted] = useState(false);

  // Call Logs & Timestamped Notes for the selected lead
  const [callLogs, setCallLogs] = useState<LeadCallLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [leadNotes, setLeadNotes] = useState<LeadNote[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [notesError, setNotesError] = useState('');

  // Active leads exclude deleted AND unqualified leads
  const activeLeads = useMemo(() => leads.filter((l) => !l.deleted_at && l.status !== 'unqualified' && l.qualification_status !== 'unqualified'), [leads]);
  const deletedLeads = useMemo(() => leads.filter((l) => Boolean(l.deleted_at)), [leads]);
  const unqualifiedLeads = useMemo(() => leads.filter((l) => !l.deleted_at && (l.status === 'unqualified' || l.qualification_status === 'unqualified')), [leads]);

  const loadData = async () => {
    setLoading(true); setDataError('');
    const leadsQuery = isAdmin
      ? supabase.from('leads').select('*').order('received_at', { ascending: false })
      : supabase.from('leads').select('*').eq('assigned_to', profile.id).order('received_at', { ascending: false });

    const clientsQuery = isAdmin
      ? supabase.from('clients').select('*').order('created_at', { ascending: false })
      : supabase.from('clients').select('*').eq('assigned_to', profile.id).order('created_at', { ascending: false });

    const profilesQuery = supabase
      .from('profiles')
      .select('id, email, full_name, role, is_active, specialization')
      .eq('is_active', true)
      .order('full_name');

    const [leadResult, profileResult, clientResult] = await Promise.all([
      leadsQuery,
      profilesQuery,
      clientsQuery,
    ]);
    if (leadResult.error || profileResult.error || clientResult.error) setDataError(friendlyError());
    else {
      setLeads((leadResult.data ?? []) as Lead[]);
      setProfiles((profileResult.data ?? []) as Profile[]);
      setClients((clientResult.data ?? []) as Client[]);
    }
    setLoading(false);
  };
  useEffect(() => { loadData(); }, [profile.id, isAdmin]);

  const loadCallLogs = async (leadId: string) => {
    setLoadingLogs(true);
    const { data, error } = await supabase
      .from('lead_call_logs')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false });
    if (!error && data) {
      setCallLogs(data as LeadCallLog[]);
    }
    setLoadingLogs(false);
  };

  const loadLeadNotes = async (leadId: string) => {
    setLoadingNotes(true);
    setNotesError('');
    const { data, error } = await supabase
      .from('lead_notes')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false });
    if (error) {
      setNotesError('Unable to load notes. Please try again.');
      setLeadNotes([]);
    } else {
      setLeadNotes((data ?? []) as LeadNote[]);
    }
    setLoadingNotes(false);
  };

  const addLeadNote = async (leadId: string, content: string) => {
    const trimmed = content.trim();
    if (!isValidLeadNoteContent(trimmed)) {
      throw new Error('Note content cannot be empty.');
    }
    const { data, error } = await supabase
      .from('lead_notes')
      .insert({
        lead_id: leadId,
        author_id: profile.id,
        content: trimmed,
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(error?.message || friendlyError());
    }
    setLeadNotes((current) => [data as LeadNote, ...current.filter((n) => n.id !== (data as LeadNote).id)]);
  };

  useEffect(() => {
    if (selectedLead) {
      loadCallLogs(selectedLead.id);
      loadLeadNotes(selectedLead.id);
    } else {
      setCallLogs([]);
      setLeadNotes([]);
      setNotesError('');
    }
  }, [selectedLead?.id]);

  const saveLead = async (
    form: LeadForm,
    id?: string,
    options?: { allowDuplicate?: boolean },
  ): Promise<LeadSaveResult> => {
    const assignedTo = isAdmin ? form.assigned_to : profile.id;
    const { notes: rawFormNotes, ...leadFields } = form;
    const initialManualNote = (rawFormNotes || '').trim();
    const basePayload = {
      ...leadFields,
      email: form.email || null,
      service: form.service || 'Not specified',
      assigned_to: assignedTo,
    };

    // Before a manual insert, check for an active non-terminal lead within the 7-day window
    // matching normalized name, normalized phone, and compatible service.
    // Never silently block: surface a reviewable warning with an explicit override.
    if (!id && !options?.allowDuplicate) {
      const normalizedName = normalizeLeadName(form.name);
      const normalizedPhone = normalizeLeadPhone(form.phone);
      if (normalizedName && isMatchablePhone(form.phone, normalizedPhone)) {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const windowMs = DEFAULT_MANUAL_ENRICH_WINDOW_DAYS * 24 * 60 * 60 * 1000;
        const windowStartIso = new Date(nowMs - windowMs).toISOString();
        const windowEndIso = new Date(nowMs + windowMs).toISOString();
        const incomingService = normalizeCanonicalService(form.service);

        const { data: currentLeads, error: duplicateCheckError } = await supabase
          .from('leads')
          .select('*')
          .is('deleted_at', null)
          .not('status', 'in', '(converted,lost,unqualified)')
          .gte('created_at', windowStartIso)
          .lte('created_at', windowEndIso);
        if (duplicateCheckError) throw new Error(friendlyError());

        const matchingLeads = ((currentLeads ?? []) as Lead[]).filter((candidate) => {
          if (candidate.deleted_at) return false;
          if (!isEligibleEnrichmentStatus(candidate.status)) return false;
          if (normalizeLeadName(candidate.name) !== normalizedName) return false;
          const candidatePhoneNorm = normalizeLeadPhone(candidate.phone);
          if (!isMatchablePhone(candidate.phone, candidatePhoneNorm) || candidatePhoneNorm !== normalizedPhone) return false;
          if (!isWithinEnrichmentWindow(candidate.created_at, nowIso, DEFAULT_MANUAL_ENRICH_WINDOW_DAYS)) return false;
          return areServicesCompatible(normalizeCanonicalService(candidate.service), incomingService);
        });

        if (matchingLeads.length > 0) {
          return { status: 'duplicate_warning', matches: matchingLeads };
        }
      }
    }

    // For existing leads, omit `notes` so legacy `leads.notes` (and any legacy Meta form blocks)
    // are never overwritten. For newly created leads, insert the initial note into `lead_notes`.
    const result = id
      ? await supabase.from('leads').update(basePayload).eq('id', id).select().maybeSingle()
      : await supabase.from('leads').insert({ ...basePayload, notes: '' }).select().maybeSingle();
    if (result.error || !result.data) throw new Error(friendlyError());

    const savedLead = result.data as Lead;
    if (!id && initialManualNote) {
      const { error: noteErr } = await supabase
        .from('lead_notes')
        .insert({
          lead_id: savedLead.id,
          author_id: profile.id,
          content: initialManualNote,
        });
      if (noteErr) {
        // Fallback safety net so initial manual notes are never lost if lead_notes insert fails
        await supabase.from('leads').update({ notes: initialManualNote }).eq('id', savedLead.id);
      }
    }

    await loadData();
    setSelectedLead(savedLead);
    setShowAdd(false);
    return { status: 'saved' };
  };

  const runLeadStatusUpdate = async (
    lead: Lead,
    nextStatus: InlineLeadStatus,
    confirmedLinkedRevert = false,
  ) => {
    const hasLinkedClient = clients.some((client) => client.lead_id === lead.id);
    await executeInlineLeadStatusUpdate({
      lead,
      nextStatus,
      hasLinkedClient,
      confirmedLinkedRevert,
      updateLeadStatusInDb: async (leadId, patch) => {
        const { error } = await supabase
          .from('leads')
          .update(patch)
          .eq('id', leadId);
        if (error) throw new Error(friendlyError());
      },
      reloadData: loadData,
      onRequireConversion: (targetLead) => {
        setStartConvertOnOpen(true);
        setSelectedLead(targetLead);
      },
      onRequireLinkedRevertConfirmation: (targetLead, targetStatus) => {
        setLinkedRevertError('');
        setPendingLinkedStatusRevert({ lead: targetLead, nextStatus: targetStatus });
      },
    });
  };

  const updateLeadStatus = async (lead: Lead, nextStatus: InlineLeadStatus) => {
    await runLeadStatusUpdate(lead, nextStatus, false);
  };

  const handleConfirmInlineLinkedRevert = async () => {
    if (!pendingLinkedStatusRevert) return;
    setConfirmingLinkedRevert(true);
    setLinkedRevertError('');
    try {
      await runLeadStatusUpdate(
        pendingLinkedStatusRevert.lead,
        pendingLinkedStatusRevert.nextStatus,
        true,
      );
      setPendingLinkedStatusRevert(null);
    } catch (e) {
      setLinkedRevertError(e instanceof Error ? e.message : friendlyError());
    } finally {
      setConfirmingLinkedRevert(false);
    }
  };

  const deleteLead = async (id: string) => {
    if (!isAdmin) throw new Error('Only administrators can delete leads.');
    const now = new Date().toISOString();
    const { error } = await supabase
      .from('leads')
      .update({ deleted_at: now, deleted_by: profile.id })
      .eq('id', id);
    if (error) throw new Error(friendlyError());
    await loadData();
    setSelectedLead(null);
  };

  const restoreLead = async (id: string) => {
    if (!isAdmin) throw new Error('Only administrators can restore leads.');
    const { error } = await supabase
      .from('leads')
      .update({ deleted_at: null, deleted_by: null })
      .eq('id', id);
    if (error) throw new Error(friendlyError());
    await loadData();
  };

  const saveCallLog = async (
    leadId: string,
    logPayload: Omit<LeadCallLog, 'id' | 'created_at' | 'salesperson_id' | 'lead_id'>,
    leadUpdates: Partial<Lead>
  ) => {
    // 1. Mark previous pending follow-ups as superseded (or cancelled if unqualified)
    const newFollowUpStatus = logPayload.qualification_result === 'unqualified' ? 'cancelled' : 'superseded';
    await supabase
      .from('lead_call_logs')
      .update({ follow_up_status: newFollowUpStatus })
      .eq('lead_id', leadId)
      .eq('follow_up_status', 'pending');

    // 2. Insert new call log
    const { error: logErr } = await supabase
      .from('lead_call_logs')
      .insert({
        lead_id: leadId,
        salesperson_id: profile.id,
        ...logPayload,
      });

    if (logErr) throw new Error(logErr.message || friendlyError());

    // 3. Update lead record
    const { data: updatedLead, error: leadErr } = await supabase
      .from('leads')
      .update(leadUpdates)
      .eq('id', leadId)
      .select()
      .maybeSingle();

    if (leadErr || !updatedLead) throw new Error(leadErr?.message || friendlyError());

    // 4. Reload data
    await loadData();
    setSelectedLead(updatedLead as Lead);
    await loadCallLogs(leadId);
  };

  const convertLead = async (leadId: string, leadForm: LeadForm, clientData: { company_name: string }) => {
    const { data: existing, error: existingErr } = await supabase.from('clients').select('id').eq('lead_id', leadId).maybeSingle();
    if (existingErr) throw new Error(friendlyError());
    const assignedTo = isAdmin ? leadForm.assigned_to : profile.id;
    const { notes: _omittedLeadNotes, ...leadFields } = leadForm;
    const leadPayload = { ...leadFields, email: leadForm.email || null, service: leadForm.service || 'Not specified', assigned_to: assignedTo, status: 'converted' as const };
    if (existing) {
      // Idempotently restore the lead's Converted status without creating a duplicate client.
      const { error: restoreErr } = await supabase.from('leads').update(leadPayload).eq('id', leadId);
      if (restoreErr) throw new Error(friendlyError());
      await loadData();
      setSelectedLead(null);
      setShowAdd(false);
      return;
    }

    // Preserve all timestamped lead_notes plus any historical legacy editable notes
    const { data: notesRows } = await supabase
      .from('lead_notes')
      .select('*')
      .eq('lead_id', leadId)
      .order('created_at', { ascending: false });
    const targetLead = leads.find((l) => l.id === leadId) || selectedLead;
    const legacyEditable = targetLead ? resolveLeadMetaResponses(targetLead).editableNotes : leadForm.notes;
    const combinedClientNotes = buildClientNotesFromLead({
      leadNotes: (notesRows ?? leadNotes) as LeadNote[],
      legacyEditableNotes: legacyEditable,
      profiles,
    });

    const clientPayload = {
      name: leadForm.name,
      company_name: clientData.company_name || null,
      phone: leadForm.phone,
      email: leadForm.email || null,
      service: leadForm.service || 'Not specified',
      source: leadForm.source,
      assigned_to: assignedTo,
      status: 'active' as const,
      lead_id: leadId,
      notes: combinedClientNotes,
    };
    const { data: client, error: clientErr } = await supabase.from('clients').insert(clientPayload).select().maybeSingle();
    if (clientErr || !client) throw new Error(friendlyError());
    const { error: leadErr } = await supabase.from('leads').update(leadPayload).eq('id', leadId);
    if (leadErr) throw new Error(friendlyError());
    await loadData();
    setSelectedLead(null);
    setShowAdd(false);
  };

  const saveClient = async (form: ClientForm, id?: string) => {
    const assignedTo = isAdmin ? form.assigned_to : profile.id;
    const payload = {
      name: form.name.trim(),
      company_name: form.company_name?.trim() || null,
      phone: form.phone.trim(),
      email: form.email?.trim() || null,
      service: form.service?.trim() || 'Not specified',
      source: form.source,
      assigned_to: assignedTo,
      status: form.status,
      notes: form.notes || '',
    };
    const result = id
      ? await supabase.from('clients').update(payload).eq('id', id).select().maybeSingle()
      : await supabase.from('clients').insert({ ...payload, lead_id: null }).select().maybeSingle();
    if (result.error || !result.data) throw new Error(friendlyError());
    await loadData();
    setSelectedClient(result.data as Client);
    setShowAddClient(false);
  };

  const [hasUnsavedSettings, setHasUnsavedSettings] = useState(false);

  const handleNavigate = (targetPage: Page) => {
    if (page === 'settings' && hasUnsavedSettings && targetPage !== 'settings') {
      const confirmLeave = window.confirm('You have unsaved changes in Agency Settings. Are you sure you want to leave without saving?');
      if (!confirmLeave) return;
    }
    setPage(targetPage);
    setMobileNav(false);
  };

  const handleNavigateToLeads = (filter: LeadQuickFilter = 'all') => {
    if (page === 'settings' && hasUnsavedSettings) {
      const confirmLeave = window.confirm('You have unsaved changes in Agency Settings. Are you sure you want to leave without saving?');
      if (!confirmLeave) return;
    }
    setLeadQuickFilter(filter);
    setPage('leads');
  };

  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return <div className="app-shell">
    <aside className={`sidebar ${mobileNav ? 'open' : ''}`}>
      <div className="brand-lockup"><img src={agencyBranding.logo_url || '/taha_logo.png'} alt={agencyBranding.agency_name} /><span>Internal workspace</span></div>
      <nav>
        <p className="nav-label">Workspace</p>
        {navItems.filter((item) => allowedPages.includes(item.id)).map(({ id, label, icon: Icon }) => {
          const isLeadsSectionActive =
            id === 'leads' && (page === 'leads' || page === 'unqualified_leads' || page === 'deleted_leads');
          return (
            <button key={id} className={page === id || isLeadsSectionActive ? 'active' : ''} onClick={() => handleNavigate(id)}>
              <Icon size={18} />
              <span>{label}</span>
              {id === 'leads' && activeLeads.length > 0 && <b>{activeLeads.length}</b>}
              {id === 'clients' && clients.length > 0 && <b>{clients.length}</b>}
            </button>
          );
        })}
      </nav>
      <div className="sidebar-bottom">
        <a
          className="sidebar-external-link"
          href={TEAMBOARD_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open Teamboard, our team task app, in a new tab"
          onClick={() => setMobileNav(false)}
        >
          <span>Open Teamboard</span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </a>
        <div className="user-chip"><div className="avatar">{profile.full_name.slice(0, 1).toUpperCase()}</div><div><strong>{profile.full_name}</strong><span>{profile.role.split('_').join(' ')}</span></div><ChevronDown size={16} /></div><button className="signout" onClick={signOut} disabled={signingOut}><LogOut size={17} /> {signingOut ? 'Signing out…' : 'Sign out'}</button></div>
    </aside>
    {mobileNav && <button className="mobile-overlay" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <main className="main-area">
      <header className={page === 'dashboard' ? 'topbar topbar-dashboard' : page === 'leads' || page === 'unqualified_leads' || page === 'deleted_leads' ? 'topbar topbar-leads' : page === 'clients' ? 'topbar topbar-clients' : page === 'attendance' ? 'topbar topbar-attendance' : page === 'team' ? 'topbar topbar-team' : page === 'settings' ? 'topbar topbar-settings' : page === 'finance' ? 'topbar topbar-finance' : 'topbar'}>
        <button className="menu-button" onClick={() => setMobileNav(true)}><Menu size={21} /></button>
        <div className="breadcrumb">
          <span>{agencyBranding.agency_name}</span>
          <i>/</i>
          {page === 'unqualified_leads' ? (
            <>
              <span>Leads</span>
              <i>/</i>
              <strong>Unqualified leads</strong>
            </>
          ) : page === 'deleted_leads' ? (
            <>
              <span>Leads</span>
              <i>/</i>
              <strong>Deleted leads</strong>
            </>
          ) : (
            <strong>{navItems.find((item) => item.id === page)?.label}</strong>
          )}
        </div>
        <div className="topbar-actions"><span className="date-label"><CalendarDays size={16} /> {new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}</span><button className="icon-button"><Bell size={18} /><i /></button><div className="top-avatar">{profile.full_name.slice(0, 1).toUpperCase()}</div></div>
      </header>
      {page === 'dashboard' && (
        <DashboardView
          leads={activeLeads}
          profile={profile}
          isFollowUpDue={isFollowUpDue}
          statusLabel={statusLabel}
          formatReceived={formatReceived}
          onOpenLeads={() => handleNavigateToLeads('all')}
          onAdd={() => setShowAdd(true)}
          onNavigateFilteredLeads={handleNavigateToLeads}
          attendanceWidget={!isAdmin ? <DashboardAttendanceWidget profile={profile} /> : null}
        />
      )}
      {page === 'leads' && (
        <LeadsView
          leads={activeLeads}
          profiles={profiles}
          profile={profile}
          loading={loading}
          error={dataError}
          onRetry={loadData}
          onAdd={() => setShowAdd(true)}
          onSelect={(lead) => {
            setStartConvertOnOpen(false);
            setSelectedLead(lead);
          }}
          onUpdateStatus={updateLeadStatus}
          quickFilter={leadQuickFilter}
          onQuickFilterChange={setLeadQuickFilter}
          deletedCount={deletedLeads.length}
          unqualifiedCount={unqualifiedLeads.length}
          onOpenDeleted={() => handleNavigate('deleted_leads')}
          onOpenUnqualified={() => handleNavigate('unqualified_leads')}
          onOpenConverted={() => setShowConverted(true)}
          sources={sources}
          statuses={statuses}
          statusLabel={statusLabel}
          isFollowUpDue={isFollowUpDue}
          formatFollowUpTime={formatFollowUpTime}
          formatReceived={formatReceived}
        />
      )}
      {page === 'clients' && (
        <ClientsView
          clients={clients}
          profiles={profiles}
          profile={profile}
          loading={loading}
          error={dataError}
          onRetry={loadData}
          onAdd={() => setShowAddClient(true)}
          onSelect={setSelectedClient}
          sources={sources}
          clientStatusLabels={clientStatusLabels}
          formatReceived={formatReceived}
        />
      )}
      {isAdmin && page === 'attendance' && <AttendanceView profile={profile} profiles={profiles} />}
      {isAdmin && page === 'unqualified_leads' && (
        <UnqualifiedLeadsView
          leads={unqualifiedLeads}
          profiles={profiles}
          loading={loading}
          error={dataError}
          reasonOptions={unqualifiedReasonOptions}
          formatReceived={formatReceived}
          onRetry={loadData}
          onSelect={(lead) => {
            setStartConvertOnOpen(false);
            setSelectedLead(lead);
          }}
          onBack={() => handleNavigate('leads')}
        />
      )}
      {isAdmin && page === 'deleted_leads' && (
        <DeletedLeadsView
          leads={deletedLeads}
          clients={clients}
          profiles={profiles}
          loading={loading}
          error={dataError}
          sources={sources}
          statusLabel={statusLabel}
          formatReceived={formatReceived}
          formatFollowUpTime={formatFollowUpTime}
          friendlyError={friendlyError}
          onRetry={loadData}
          onRestore={restoreLead}
          onBack={() => handleNavigate('leads')}
        />
      )}
      {isAdmin && page === 'team' && (
        <TeamView
          profile={profile}
          salesSpecializations={salespersonSpecializations}
          specializationLabels={salespersonSpecializationLabels}
          friendlyError={friendlyError}
        />
      )}
      {isAdmin && page === 'finance' && <FinanceView />}
      {isAdmin && page === 'settings' && (
        <SettingsView
          profile={profile}
          profiles={profiles}
          salesSpecializations={salesSpecializations}
          specializationLabels={specializationLabels}
          onDirtyChange={setHasUnsavedSettings}
          onAgencyBrandingChange={onAgencyBrandingChange}
        />
      )}
    </main>
    {showAdd && (
      <LeadModal
        profiles={profiles}
        profile={profile}
        onClose={() => setShowAdd(false)}
        onSave={(form, options) => saveLead(form, undefined, options)}
        onOpenExisting={(existingLead) => {
          setShowAdd(false);
          setSelectedLead(existingLead);
        }}
      />
    )}
    {showAddClient && (
      <ClientCreateModal
        profiles={profiles}
        profile={profile}
        emptyClientForm={emptyClientForm}
        sources={sources}
        clientStatuses={clientStatuses}
        clientStatusLabels={clientStatusLabels}
        friendlyError={friendlyError}
        onClose={() => setShowAddClient(false)}
        onSave={(form) => saveClient(form)}
      />
    )}
    {selectedLead && (
      <LeadDetail
        key={`${selectedLead.id}-${startConvertOnOpen ? 'convert' : 'view'}`}
        lead={selectedLead}
        hasLinkedClient={clients.some((client) => client.lead_id === selectedLead.id)}
        initialConvertPrompt={startConvertOnOpen}
        profiles={profiles}
        profile={profile}
        callLogs={callLogs}
        loadingLogs={loadingLogs}
        leadNotes={leadNotes}
        loadingNotes={loadingNotes}
        notesError={notesError}
        onAddNote={(content) => addLeadNote(selectedLead.id, content)}
        onClose={() => {
          setStartConvertOnOpen(false);
          setSelectedLead(null);
        }}
        onSave={(form) => saveLead(form, selectedLead.id)}
        onSaveCallLog={(logPayload, leadUpdates) => saveCallLog(selectedLead.id, logPayload, leadUpdates)}
        onConvert={async (form, clientData) => {
          await convertLead(selectedLead.id, form, clientData);
          setStartConvertOnOpen(false);
        }}
        onDelete={isAdmin ? deleteLead : undefined}
      />
    )}
    {selectedClient && (
      <ClientDetailModal
        key={selectedClient.id}
        client={selectedClient}
        profiles={profiles}
        profile={profile}
        sources={sources}
        clientStatuses={clientStatuses}
        clientStatusLabels={clientStatusLabels}
        formatReceived={formatReceived}
        friendlyError={friendlyError}
        onClose={() => setSelectedClient(null)}
        onSave={(form) => saveClient(form, selectedClient.id)}
      />
    )}
    {pendingLinkedStatusRevert && (
      <div
        className="crm-lead-modal-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !confirmingLinkedRevert) {
            setPendingLinkedStatusRevert(null);
            setLinkedRevertError('');
          }
        }}
      >
        <section
          className="confirm-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm status change for linked lead"
        >
          <div className="confirm-icon" style={{ background: '#fef3c7', color: '#b45309' }}>
            <CircleAlert size={24} />
          </div>
          <h3>Change status of converted lead?</h3>
          <p className="confirm-subtitle">
            This lead already has a linked client record. Changing its status will not remove or modify that client.
          </p>
          <p className="crm-linked-confirm-note">
            Only the lead status for <strong>{pendingLinkedStatusRevert.lead.name}</strong> will change to{' '}
            <strong>{statusLabel(pendingLinkedStatusRevert.nextStatus)}</strong>. The client record will remain in Clients.
          </p>
          {linkedRevertError && <div className="auth-message"><CircleAlert size={16} />{linkedRevertError}</div>}
          <div className="drawer-footer">
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                setPendingLinkedStatusRevert(null);
                setLinkedRevertError('');
              }}
              disabled={confirmingLinkedRevert}
            >
              Cancel
            </button>
            <button
              type="button"
              className="lime-button"
              onClick={handleConfirmInlineLinkedRevert}
              disabled={confirmingLinkedRevert}
            >
              {confirmingLinkedRevert ? 'Updating…' : 'Confirm status change'}
            </button>
          </div>
        </section>
      </div>
    )}
    {showConverted && <ConvertedLeadsView leads={activeLeads.filter((l) => l.status === 'converted')} clients={clients} profiles={profiles} onClose={() => setShowConverted(false)} onOpenClient={(c) => { setShowConverted(false); setSelectedClient(c); }} />}
  </div>;
}

// ============================================================================
// OFFICE GPS ATTENDANCE WIDGET (Non-Admin Dashboard)
// ============================================================================

interface GPSFix {
  latitude: number;
  longitude: number;
  accuracy: number;
  distanceMeters: number;
  timestamp: number;
}

type GPSState = {
  active: boolean;
  action: 'check_in' | 'check_out';
  phase: 'idle' | 'acquiring' | 'submitting' | 'insufficient' | 'rejected' | 'error';
  sampleCount: number;
  currentFix: GPSFix | null;
  bestFix: GPSFix | null;
  errorMessage?: string;
};

function DashboardAttendanceWidget({ profile }: { profile: Profile }) {
  const [record, setRecord] = useState<AttendanceRecord | null>(null);
  const [settings, setSettings] = useState<AttendanceSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [gpsState, setGpsState] = useState<GPSState>({
    active: false,
    action: 'check_in',
    phase: 'idle',
    sampleCount: 0,
    currentFix: null,
    bestFix: null,
  });

  const watchIdRef = useRef<number | null>(null);
  const timeoutRef = useRef<any>(null);
  const samplesRef = useRef<GPSFix[]>([]);
  const isSubmittingRef = useRef<boolean>(false);

  const todayStr = useMemo(() => getTodayDateString(), []);

  const loadAttendance = async () => {
    try {
      setLoading(true);
      const [settingsRes, recordRes] = await Promise.all([
        supabase.from('attendance_settings').select('*').eq('id', 'default').maybeSingle(),
        supabase.from('attendance_records').select('*').eq('profile_id', profile.id).eq('attendance_date', todayStr).maybeSingle(),
      ]);

      if (settingsRes.data) {
        setSettings(settingsRes.data);
      }
      if (recordRes.data) {
        setRecord(recordRes.data);
      } else {
        setRecord(null);
      }
    } catch (err: any) {
      console.error('Error loading attendance status:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAttendance();
  }, [profile.id, todayStr]);

  const stopGPSWatch = () => {
    if (watchIdRef.current != null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopGPSWatch();
    };
  }, []);

  const cancelGPSFlow = () => {
    stopGPSWatch();
    isSubmittingRef.current = false;
    setGpsState((prev) => ({
      ...prev,
      active: false,
      phase: 'idle',
    }));
  };

  const submitAttendanceFix = async (action: 'check_in' | 'check_out', fix: GPSFix) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setGpsState((prev) => ({ ...prev, phase: 'submitting', bestFix: fix }));

    try {
      const rpcName = action === 'check_in' ? 'record_attendance_check_in' : 'record_attendance_check_out';
      const { data, error } = await supabase.rpc(rpcName, {
        p_latitude: fix.latitude,
        p_longitude: fix.longitude,
        p_accuracy: fix.accuracy,
      });

      if (error) {
        setGpsState((prev) => ({
          ...prev,
          phase: 'rejected',
          errorMessage: error.message || `Failed to record ${action.replace('_', ' ')}.`,
        }));
        return;
      }

      if (data?.record) {
        setRecord(data.record);
        setMessage({ type: 'success', text: data.message || `Successfully recorded ${action.replace('_', ' ')}!` });
      } else {
        await loadAttendance();
        setMessage({ type: 'success', text: `Attendance updated successfully.` });
      }

      setGpsState((prev) => ({ ...prev, active: false, phase: 'idle' }));
    } catch (err: any) {
      setGpsState((prev) => ({
        ...prev,
        phase: 'rejected',
        errorMessage: err.message || 'Server error recording attendance.',
      }));
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const startGPSFlow = (action: 'check_in' | 'check_out') => {
    setMessage(null);
    stopGPSWatch();
    isSubmittingRef.current = false;
    samplesRef.current = [];

    if (!navigator.geolocation) {
      setMessage({ type: 'error', text: 'Geolocation is not supported by your browser.' });
      return;
    }

    const officeLat = Number(settings?.office_lat) || 13.0693169;
    const officeLng = Number(settings?.office_lng) || 80.1814571;
    const maxAccuracy = Number(settings?.max_gps_accuracy_meters) || 150.0;

    setGpsState({
      active: true,
      action,
      phase: 'acquiring',
      sampleCount: 0,
      currentFix: null,
      bestFix: null,
      errorMessage: undefined,
    });

    const evaluateSamples = (samples: GPSFix[]) => {
      stopGPSWatch();
      if (samples.length === 0) {
        setGpsState((prev) => ({
          ...prev,
          phase: 'error',
          errorMessage: 'Could not obtain a GPS fix from your device. Please ensure location services are enabled and try again.',
        }));
        return;
      }

      // Pick reading with lowest accuracy radius in metres
      const best = samples.reduce((b, s) => (!b || s.accuracy < b.accuracy ? s : b), samples[0]);

      if (best.accuracy > maxAccuracy) {
        setGpsState((prev) => ({
          ...prev,
          phase: 'insufficient',
          bestFix: best,
          errorMessage: `GPS accuracy (±${Math.round(best.accuracy)}m) is insufficient. Office attendance requires accuracy within ±${Math.round(maxAccuracy)}m.`,
        }));
        return;
      }

      // Reliable reading: proceed to authoritative backend verification
      submitAttendanceFix(action, best);
    };

    // Safety timeout: settle after 7 seconds of sampling
    timeoutRef.current = setTimeout(() => {
      if (samplesRef.current.length > 0) {
        evaluateSamples(samplesRef.current);
      } else {
        stopGPSWatch();
        setGpsState((prev) => ({
          ...prev,
          phase: 'error',
          errorMessage: 'GPS request timed out waiting for a fix. Please try again with a clearer view of the sky or near an open window.',
        }));
      }
    }, 7000);

    try {
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const acc = pos.coords.accuracy;
          const dist = calculateClientDistanceMeters(lat, lng, officeLat, officeLng);

          const fix: GPSFix = {
            latitude: lat,
            longitude: lng,
            accuracy: acc,
            distanceMeters: dist,
            timestamp: pos.timestamp || Date.now(),
          };

          samplesRef.current.push(fix);
          const currentCount = samplesRef.current.length;
          const currentBest = samplesRef.current.reduce((b, s) => (!b || s.accuracy < b.accuracy ? s : b), fix);

          setGpsState((prev) => ({
            ...prev,
            sampleCount: currentCount,
            currentFix: fix,
            bestFix: currentBest,
          }));

          // Fast-path: if accuracy is <= 25m (satellite lock) and we have >= 2 readings, settle immediately
          if (fix.accuracy <= 25 && currentCount >= 2) {
            evaluateSamples(samplesRef.current);
          } else if (currentCount >= 4) {
            evaluateSamples(samplesRef.current);
          }
        },
        (err) => {
          stopGPSWatch();
          let msg = 'Could not acquire GPS position.';
          if (err.code === 1) {
            msg = 'Location permission was denied. Please allow location access in your browser settings to verify your attendance within the office geofence.';
          } else if (err.code === 2) {
            msg = 'GPS position unavailable. Please ensure your device location is enabled and try again.';
          } else if (err.code === 3) {
            msg = 'GPS request timed out. Please click Retry GPS Reading with clear reception.';
          }
          setGpsState((prev) => ({
            ...prev,
            phase: 'error',
            errorMessage: msg,
          }));
        },
        {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0,
        }
      );
    } catch (e: any) {
      stopGPSWatch();
      setGpsState((prev) => ({
        ...prev,
        phase: 'error',
        errorMessage: e.message || 'Error initializing browser geolocation.',
      }));
    }
  };

  const isCheckedIn = !!record?.check_in_time;
  const isCheckedOut = !!record?.check_out_time;

  return (
    <section className="attendance-widget-card">
      <div className="attendance-widget-header">
        <div className="attendance-widget-title-group">
          <p className="eyebrow" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
            <MapPin size={13} style={{ color: '#4a5c2d' }} />
            Office GPS Attendance / 100m Geofence
          </p>
          <h2>Today&apos;s Attendance</h2>
          <p>
            Registered Office: {settings?.office_address || '2/116, Daya Sadan Main Road, Pallavan Nagar, Koyambedu, Chennai'} • Timezone: {settings?.timezone || 'Asia/Kolkata'}
          </p>
        </div>

        <div style={{ textAlign: 'right' }}>
          <span style={{ font: "11px 'DM Mono', monospace", color: '#77796f', textTransform: 'uppercase' }}>
            Shift Threshold: {formatShiftThreshold(settings?.late_threshold_time)}
          </span>
        </div>
      </div>

      <div className="attendance-widget-body">
        <div className="attendance-status-box">
          <div
            className={`attendance-status-icon-wrap ${
              isCheckedOut ? 'done' : isCheckedIn ? (record?.status === 'late' ? 'late' : 'active') : ''
            }`}
          >
            {isCheckedOut ? (
              <CheckCircle2 size={24} />
            ) : isCheckedIn ? (
              record?.status === 'late' ? <Clock3 size={24} /> : <Check size={24} />
            ) : (
              <MapPin size={24} />
            )}
          </div>

          <div className="attendance-status-details">
            {loading ? (
              <span>Checking attendance status...</span>
            ) : isCheckedOut ? (
              <>
                <strong>Workday Completed</strong>
                <span>
                  Checked In: {formatAttendanceTime(record.check_in_time)} • Checked Out: {formatAttendanceTime(record.check_out_time)} ({calculateWorkDuration(record.check_in_time, record.check_out_time)})
                </span>
              </>
            ) : isCheckedIn ? (
              <>
                <strong>
                  Checked In — {record.status === 'late' ? 'Late Arrival' : 'On Time'}
                  {record.verification_status === 'flagged' && <span style={{ color: '#986a30', fontSize: 11, fontWeight: 500, marginLeft: 8 }}>(Marginal GPS Accuracy)</span>}
                </strong>
                <span>
                  Checked in at {formatAttendanceTime(record.check_in_time)} ({formatDistanceMeters(record.check_in_distance_meters)} from office, ±{Math.round(record.check_in_accuracy || 0)}m GPS accuracy)
                </span>
              </>
            ) : (
              <>
                <strong>Not Checked In Today</strong>
                <span>
                  Attendance must be marked within 100 metres of the registered office. High-accuracy GPS will only be captured when you click Check In.
                </span>
              </>
            )}
          </div>
        </div>

        <div className="attendance-actions-group">
          <button
            type="button"
            className="attendance-btn-checkin"
            disabled={loading || gpsState.active || isCheckedIn}
            onClick={() => startGPSFlow('check_in')}
            title={isCheckedIn ? 'You have already checked in today' : 'Record check-in within office radius'}
          >
            <Crosshair size={16} />
            {isCheckedIn ? 'Checked In' : 'Check In'}
          </button>

          <button
            type="button"
            className="attendance-btn-checkout"
            disabled={loading || gpsState.active || !isCheckedIn || isCheckedOut}
            onClick={() => startGPSFlow('check_out')}
            title={
              !isCheckedIn
                ? 'Check in is required before checking out'
                : isCheckedOut
                ? 'Already checked out for today'
                : 'Record check-out within office radius'
            }
          >
            <LogOut size={16} />
            {isCheckedOut ? 'Checked Out' : 'Check Out'}
          </button>
        </div>
      </div>

      {/* Live GPS Telemetry Panel during acquisition & error / retry */}
      {gpsState.active && (
        <div className={`gps-telemetry-panel ${gpsState.phase}`}>
          <div className="gps-telemetry-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Crosshair size={16} className={gpsState.phase === 'acquiring' ? 'spin' : ''} style={{ color: '#386342' }} />
              <strong style={{ fontSize: 13, color: '#272a24' }}>
                {gpsState.action === 'check_in' ? 'Check In' : 'Check Out'} — GPS Location Verification
              </strong>
            </div>
            <span className={`gps-phase-pill ${gpsState.phase}`}>
              {gpsState.phase === 'acquiring' && `Sampling GPS (${gpsState.sampleCount}/4)...`}
              {gpsState.phase === 'submitting' && 'Verifying with Server...'}
              {gpsState.phase === 'insufficient' && 'Accuracy Insufficient'}
              {gpsState.phase === 'rejected' && 'Server Rejected'}
              {gpsState.phase === 'error' && 'Sensor Error'}
            </span>
          </div>

          <div className="gps-telemetry-grid">
            <div className="gps-telemetry-item">
              <span className="gps-telemetry-label">Detected Coordinates</span>
              <strong className="gps-telemetry-value">
                {gpsState.bestFix || gpsState.currentFix
                  ? `${(gpsState.bestFix || gpsState.currentFix)!.latitude.toFixed(6)}, ${(gpsState.bestFix || gpsState.currentFix)!.longitude.toFixed(6)}`
                  : 'Acquiring satellite fix...'}
              </strong>
              <small className="gps-telemetry-sub">Hardware / Browser GPS</small>
            </div>

            <div className="gps-telemetry-item">
              <span className="gps-telemetry-label">Reported Accuracy</span>
              <strong className="gps-telemetry-value">
                {gpsState.bestFix || gpsState.currentFix
                  ? `±${Math.round((gpsState.bestFix || gpsState.currentFix)!.accuracy)} m`
                  : '—'}
              </strong>
              <small className="gps-telemetry-sub">
                {gpsState.bestFix || gpsState.currentFix
                  ? (gpsState.bestFix || gpsState.currentFix)!.accuracy <= 30
                    ? 'High Precision'
                    : (gpsState.bestFix || gpsState.currentFix)!.accuracy <= (Number(settings?.max_gps_accuracy_meters) || 150)
                    ? 'Acceptable (≤150m)'
                    : 'Poor (>150m threshold)'
                  : 'Max allowed: ±150m'}
              </small>
            </div>

            <div className="gps-telemetry-item">
              <span className="gps-telemetry-label">Distance from Office</span>
              <strong className="gps-telemetry-value">
                {gpsState.bestFix || gpsState.currentFix
                  ? formatDistanceMeters((gpsState.bestFix || gpsState.currentFix)!.distanceMeters)
                  : '—'}
              </strong>
              <small className="gps-telemetry-sub">
                {gpsState.bestFix || gpsState.currentFix
                  ? (gpsState.bestFix || gpsState.currentFix)!.distanceMeters <= (Number(settings?.geofence_radius_meters) || 100)
                    ? 'Inside 100m Geofence'
                    : `Outside Geofence (${Math.round((gpsState.bestFix || gpsState.currentFix)!.distanceMeters)}m > 100m)`
                  : 'Geofence limit: 100m'}
              </small>
            </div>
          </div>

          {gpsState.errorMessage && (
            <div className="gps-telemetry-alert error">
              <AlertTriangle size={15} style={{ flexShrink: 0 }} />
              <div>{gpsState.errorMessage}</div>
            </div>
          )}

          {(gpsState.phase === 'insufficient' || gpsState.phase === 'error') && (
            <div className="gps-troubleshooting-card">
              <p style={{ fontWeight: 600, fontSize: 12, margin: '0 0 6px 0', color: '#272a24' }}>
                Device Location Guidance (Windows / Android / iPhone):
              </p>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11, color: '#57534e', lineHeight: 1.6 }}>
                <li><strong>Windows Laptops:</strong> In <em>Settings &gt; Privacy &amp; security &gt; Location</em>, ensure Location Services are ON. Moving closer to an open window enhances accuracy.</li>
                <li><strong>iPhones (iOS Safari / Chrome):</strong> In <em>Settings &gt; Safari (or Chrome) &gt; Location</em>, verify that <strong>Precise Location</strong> is toggled <strong>ON</strong>.</li>
                <li><strong>Android Phones:</strong> Enable <strong>Google Location Accuracy</strong> in <em>Settings &gt; Location</em> for optimal satellite lock.</li>
              </ul>
            </div>
          )}

          <div className="gps-telemetry-actions">
            {(gpsState.phase === 'insufficient' || gpsState.phase === 'rejected' || gpsState.phase === 'error') && (
              <button
                type="button"
                className="gps-btn-retry"
                onClick={() => startGPSFlow(gpsState.action)}
              >
                <RotateCcw size={14} />
                Retry GPS Reading
              </button>
            )}
            <button
              type="button"
              className="gps-btn-cancel"
              onClick={cancelGPSFlow}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {message && (
        <div className={`attendance-alert ${message.type}`}>
          {message.type === 'error' && <AlertTriangle size={16} style={{ flexShrink: 0 }} />}
          {message.type === 'success' && <CheckCircle2 size={16} style={{ flexShrink: 0 }} />}
          {message.type === 'info' && <Clock size={16} style={{ flexShrink: 0 }} />}
          <div style={{ flex: 1 }}>{message.text}</div>
          <button
            type="button"
            onClick={() => setMessage(null)}
            style={{ border: 0, background: 'none', color: 'inherit', padding: 2, cursor: 'pointer' }}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

function EmptyState({ compact = false, onAdd }: { compact?: boolean; onAdd?: () => void }) {
  return <div className={`empty-state ${compact ? 'compact' : ''}`}>
    <div className="empty-icon"><Target size={22} /></div>
    <h3>{compact ? 'No activity yet' : 'Your pipeline is clear'}</h3>
    <p>{compact ? 'New lead activity will appear here.' : 'Add your first lead to start building momentum.'}</p>
    {!compact && onAdd && <button className="lime-button" onClick={onAdd}><CirclePlus size={17} /> Add a lead</button>}
  </div>;
}

function LeadModal({
  profiles,
  profile,
  onClose,
  onSave,
  onOpenExisting,
}: {
  profiles: Profile[];
  profile: Profile;
  onClose: () => void;
  onSave: (form: LeadForm, options?: { allowDuplicate?: boolean }) => Promise<LeadSaveResult | void>;
  onOpenExisting?: (lead: Lead) => void;
}) {
  const initial: LeadForm = { ...emptyForm, assigned_to: profile.role === 'admin' ? null : profile.id };
  return (
    <LeadEditor
      title="Add a new lead"
      profiles={profiles}
      profile={profile}
      initial={initial}
      onClose={onClose}
      onSave={onSave}
      onOpenExisting={onOpenExisting}
    />
  );
}

function LeadDetail({
  lead,
  hasLinkedClient = false,
  initialConvertPrompt = false,
  profiles,
  profile,
  callLogs = [],
  loadingLogs = false,
  leadNotes = [],
  loadingNotes = false,
  notesError = '',
  onAddNote,
  onClose,
  onSave,
  onSaveCallLog,
  onConvert,
  onDelete,
}: {
  lead: Lead;
  hasLinkedClient?: boolean;
  initialConvertPrompt?: boolean;
  profiles: Profile[];
  profile: Profile;
  callLogs?: LeadCallLog[];
  loadingLogs?: boolean;
  leadNotes?: LeadNote[];
  loadingNotes?: boolean;
  notesError?: string;
  onAddNote?: (content: string) => Promise<void>;
  onClose: () => void;
  onSave: (form: LeadForm) => Promise<LeadSaveResult | void>;
  onSaveCallLog: (logPayload: Omit<LeadCallLog, 'id' | 'created_at' | 'salesperson_id' | 'lead_id'>, leadUpdates: Partial<Lead>) => Promise<void>;
  onConvert: (form: LeadForm, clientData: { company_name: string }) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}) {
  const notesResolution = useMemo(() => resolveLeadMetaResponses(lead), [lead]);

  const initial: LeadForm = {
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    source: lead.source,
    service: lead.service,
    assigned_to: lead.assigned_to,
    status: lead.status,
    follow_up_date: lead.follow_up_date,
    notes: notesResolution.editableNotes,
  };

  return <LeadEditor
    title="Lead details"
    profiles={profiles}
    profile={profile}
    initial={initial}
    lead={lead}
    hasLinkedClient={hasLinkedClient}
    initialConvertPrompt={initialConvertPrompt}
    resolvedMetaResponses={notesResolution.metaResponses}
    legacyMetaExtraction={notesResolution.legacyExtraction}
    callLogs={callLogs}
    loadingLogs={loadingLogs}
    leadNotes={leadNotes}
    loadingNotes={loadingNotes}
    notesError={notesError}
    onAddNote={onAddNote}
    onClose={onClose}
    onSave={onSave}
    onSaveCallLog={onSaveCallLog}
    onConvert={onConvert}
    onDelete={onDelete}
    detail
  />;
}

function LeadEditor({
  title,
  profiles,
  profile,
  initial,
  lead,
  hasLinkedClient = false,
  initialConvertPrompt = false,
  resolvedMetaResponses = null,
  legacyMetaExtraction = null,
  callLogs = [],
  loadingLogs = false,
  leadNotes = [],
  loadingNotes = false,
  notesError = '',
  onAddNote,
  onClose,
  onSave,
  onOpenExisting,
  onSaveCallLog,
  onConvert,
  onDelete,
  detail = false,
}: {
  title: string;
  profiles: Profile[];
  profile: Profile;
  initial: LeadForm;
  lead?: Lead;
  hasLinkedClient?: boolean;
  initialConvertPrompt?: boolean;
  resolvedMetaResponses?: MetaFormResponsesData | null;
  legacyMetaExtraction?: LegacyMetaNotesExtraction | null;
  callLogs?: LeadCallLog[];
  loadingLogs?: boolean;
  leadNotes?: LeadNote[];
  loadingNotes?: boolean;
  notesError?: string;
  onAddNote?: (content: string) => Promise<void>;
  onClose: () => void;
  onSave: (form: LeadForm, options?: { allowDuplicate?: boolean }) => Promise<LeadSaveResult | void>;
  onOpenExisting?: (lead: Lead) => void;
  onSaveCallLog?: (logPayload: Omit<LeadCallLog, 'id' | 'created_at' | 'salesperson_id' | 'lead_id'>, leadUpdates: Partial<Lead>) => Promise<void>;
  onConvert?: (form: LeadForm, clientData: { company_name: string }) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  detail?: boolean;
}) {
  const isMetaLead = Boolean(lead?.meta_lead_id);
  const isAdmin = profile.role === 'admin';

  const [form, setForm] = useState<LeadForm>(initial);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [duplicateMatches, setDuplicateMatches] = useState<Lead[]>([]);
  const [showConvertConfirm, setShowConvertConfirm] = useState(Boolean(initialConvertPrompt));
  const [showCompleteClient, setShowCompleteClient] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showLinkedRevertConfirm, setShowLinkedRevertConfirm] = useState(false);
  const [pendingRevertForm, setPendingRevertForm] = useState<LeadForm | null>(null);
  const [companyName, setCompanyName] = useState('');
  const [converting, setConverting] = useState(false);

  // Call workflow wizard modal state
  const [callWorkflowMode, setCallWorkflowMode] = useState<'outgoing' | 'incoming' | null>(null);
  const lastPersistedNotesRef = useRef<string>(initial.notes);

  // Safely synchronize newly persisted notes (e.g. after CallWorkflowModal appends a
  // timestamped call log) without overwriting unsaved salesperson edits or duplicating entries.
  useEffect(() => {
    const prevBaseline = lastPersistedNotesRef.current;
    if (initial.notes === prevBaseline) return;
    setForm((current) => ({
      ...current,
      notes: mergeSyncedEditableNotes(current.notes, prevBaseline, initial.notes),
    }));
    lastPersistedNotesRef.current = initial.notes;
  }, [initial.notes]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (saving || deleting || converting || callWorkflowMode || showDeleteConfirm || showConvertConfirm || showCompleteClient || showLinkedRevertConfirm) {
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, deleting, converting, callWorkflowMode, showDeleteConfirm, showConvertConfirm, showCompleteClient, showLinkedRevertConfirm, onClose]);

  const update = <K extends keyof LeadForm>(key: K, value: LeadForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    if (duplicateMatches.length > 0 && (key === 'name' || key === 'phone' || key === 'service')) {
      setDuplicateMatches([]);
    }
  };

  const buildFormToSubmit = (): LeadForm => {
    const reconstructedNotes = reconstructLegacyNotes(form.notes, legacyMetaExtraction);
    return isMetaLead
      ? { ...form, source: 'Meta Ads' as const, notes: reconstructedNotes }
      : { ...form, notes: reconstructedNotes };
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    // Lock source to 'Meta Ads' if received from Meta and losslessly preserve legacy Meta blocks
    const formToSubmit = buildFormToSubmit();
    if (detail && !hasLinkedClient && initial.status !== 'converted' && formToSubmit.status === 'converted' && onConvert) {
      setShowConvertConfirm(true);
      setSaving(false);
      return;
    }
    if (
      detail &&
      requiresLinkedClientStatusChangeConfirmation({
        currentStatus: initial.status,
        nextStatus: formToSubmit.status,
        hasLinkedClient,
      })
    ) {
      setPendingRevertForm(formToSubmit);
      setShowLinkedRevertConfirm(true);
      setSaving(false);
      return;
    }
    try {
      const result = await onSave(formToSubmit);
      if (result && result.status === 'duplicate_warning') {
        setDuplicateMatches(result.matches);
      } else {
        setDuplicateMatches([]);
      }
    } catch {
      setError(friendlyError());
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmLinkedStatusRevert = async () => {
    if (!pendingRevertForm) return;
    setSaving(true);
    setError('');
    try {
      const result = await onSave(pendingRevertForm);
      if (result && result.status === 'duplicate_warning') {
        setDuplicateMatches(result.matches);
      } else {
        setDuplicateMatches([]);
      }
      setShowLinkedRevertConfirm(false);
      setPendingRevertForm(null);
    } catch {
      setError(friendlyError());
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDuplicateCreate = async () => {
    setSaving(true);
    setError('');
    const formToSubmit = buildFormToSubmit();
    try {
      await onSave(formToSubmit, { allowDuplicate: true });
      setDuplicateMatches([]);
    } catch {
      setError(friendlyError());
    } finally {
      setSaving(false);
    }
  };

  const handleConvert = async () => {
    setConverting(true);
    setError('');
    try {
      const formToSubmit = buildFormToSubmit();
      await onConvert!(formToSubmit, { company_name: companyName });
      setShowCompleteClient(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : friendlyError());
    } finally {
      setConverting(false);
    }
  };

  const handleDelete = async () => {
    if (!lead?.id || !onDelete) return;
    setDeleting(true);
    setError('');
    try {
      await onDelete(lead.id);
      setShowDeleteConfirm(false);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : friendlyError());
      setDeleting(false);
    }
  };

  const followUpScheduled = Boolean(lead?.next_follow_up_at || lead?.follow_up_date);
  const followUpDue = lead ? isFollowUpDue(lead) : false;
  const metaResponses = detail ? resolvedMetaResponses : null;

  return <div className="crm-lead-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving && !deleting) onClose(); }}>
    <section className="crm-lead-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="drawer-header">
        <div>
          <p className="eyebrow">{detail ? 'Lead record' : 'New opportunity'}</p>
          <h2>{title}</h2>
        </div>
        <button className="close-button" onClick={onClose} disabled={saving || deleting}><X size={20} /></button>
      </div>

      {detail && lead && onSaveCallLog && (
        <div style={{ paddingTop: 20 }}>
          {/* Quick Call Action Buttons */}
          <div className="call-actions-row">
            <button
              type="button"
              className="call-btn-outgoing"
              onClick={() => setCallWorkflowMode('outgoing')}
            >
              <PhoneCall size={16} /> Log Call (Contacted)
            </button>
            <button
              type="button"
              className="call-btn-incoming"
              onClick={() => setCallWorkflowMode('incoming')}
            >
              <PhoneIncoming size={16} /> Lead Called Back
            </button>
          </div>

          {/* Active Follow-up Banner */}
          {followUpScheduled && lead.status !== 'unqualified' && (
            <div className={`followup-active-card ${followUpDue ? 'due' : ''}`}>
              <div className="followup-card-left">
                <Clock size={20} />
                <div>
                  <strong>{formatFollowUpTime(lead.next_follow_up_at, lead.follow_up_date)}</strong>
                  <span>{followUpDue ? 'Follow-up is currently due — call customer' : 'Next scheduled follow-up'}</span>
                </div>
              </div>
              <span className={`followup-pill-badge ${followUpDue ? 'due' : 'scheduled'}`}>
                {followUpDue ? 'Due Now' : 'Scheduled'}
              </span>
            </div>
          )}

          {/* Unqualified Banner if lead is unqualified */}
          {lead.status === 'unqualified' && (
            <div className="unqualified-warning">
              <Ban size={18} />
              <div>
                <strong>Unqualified Lead</strong>
                <span>Reason: {lead.unqualified_reason || 'Not specified'}. Removed from active sales pipeline.</span>
              </div>
            </div>
          )}
        </div>
      )}

      <form className="lead-form" onSubmit={submit} style={{ paddingTop: detail ? 8 : 28 }}>
        <div className="form-grid">
          <label>Full name<input value={form.name} onChange={(event) => update('name', event.target.value)} placeholder="e.g. Ahmed Khan" required /></label>
          <label>Phone number<input value={form.phone} onChange={(event) => update('phone', event.target.value)} placeholder="+92 300 0000000" required /></label>
          <label>Email address<input type="email" value={form.email ?? ''} onChange={(event) => update('email', event.target.value)} placeholder="Optional" /></label>
          <label>Interested service<input value={form.service} onChange={(event) => update('service', event.target.value)} placeholder="e.g. Social media management" /></label>

          {isMetaLead ? (
            <div className="locked-field">
              <label>Lead source</label>
              <div className="locked-input">
                <Lock size={14} className="locked-icon" />
                <span>Meta Ads</span>
                <span className="locked-badge">Locked</span>
              </div>
              <small className="locked-helper">Automatically set by Meta Instant Form</small>
            </div>
          ) : (
            <label>
              Lead source
              <select value={form.source} onChange={(event) => update('source', event.target.value as Lead['source'])}>
                {sources.slice(1).map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
          )}

          <label>
            Assigned salesperson
            {profile.role === 'admin' ? (
              <select value={form.assigned_to ?? ''} onChange={(event) => update('assigned_to', event.target.value || null)}>
                <option value="">Unassigned</option>
                {profiles.map((person) => <option value={person.id} key={person.id}>{person.full_name}</option>)}
              </select>
            ) : (
              <select value={profile.id} disabled>
                <option value={profile.id}>{profile.full_name} (You)</option>
              </select>
            )}
          </label>

          <label>
            Lead status
            <select value={form.status} onChange={(event) => update('status', event.target.value as Lead['status'])}>
              {statuses.map((item) => <option key={item} value={item}>{statusLabel(item)}</option>)}
            </select>
          </label>

          <label>
            Follow-up date
            <input type="date" value={form.follow_up_date ?? ''} onChange={(event) => update('follow_up_date', event.target.value || null)} />
          </label>
        </div>

        {metaResponses && (
          <section
            className="crm-meta-responses-card"
            aria-label="Meta Lead Form Responses"
          >
            <div className="crm-meta-responses-header">
              <div>
                <h3>Meta Lead Form Responses</h3>
                {metaResponses.form_name && (
                  <p className="crm-meta-responses-form-name">{metaResponses.form_name}</p>
                )}
              </div>
              <span className="crm-meta-readonly-badge">
                <Lock size={11} aria-hidden="true" /> Read-only
              </span>
            </div>

            {metaResponses.responses.length > 0 && (
              <dl className="crm-meta-responses-list">
                {metaResponses.responses.map((item, idx) => (
                  <div className="crm-meta-response-item" key={`${item.label}-${idx}`}>
                    <dt>{item.label}</dt>
                    <dd>
                      {item.values.length > 1 ? (
                        <div className="crm-meta-response-chips">
                          {item.values.map((val, vIdx) => (
                            <span className="crm-meta-response-chip" key={`${val}-${vIdx}`}>
                              {val}
                            </span>
                          ))}
                        </div>
                      ) : (
                        item.values[0]
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            )}

            {(metaResponses.form_id || metaResponses.campaign_name || metaResponses.ad_name || metaResponses.specialization_pool) && (
              <div className="crm-meta-responses-context">
                {metaResponses.specialization_pool && <span>Pool: {metaResponses.specialization_pool}</span>}
                {metaResponses.campaign_name && <span>Campaign: {metaResponses.campaign_name}</span>}
                {metaResponses.ad_name && <span>Ad: {metaResponses.ad_name}</span>}
                {metaResponses.form_id && <span>Form ID: {metaResponses.form_id}</span>}
              </div>
            )}
          </section>
        )}

        {(() => {
          const websiteAttr = lead ? normalizeWebsiteAttribution(lead.website_metadata) : null;
          if (!websiteAttr) return null;
          return (
            <section
              className="crm-meta-responses-card"
              aria-label="Website Attribution"
            >
              <div className="crm-meta-responses-header">
                <div>
                  <h3>
                    <Globe size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6, color: '#0d9488' }} />
                    Website Attribution
                  </h3>
                  {(websiteAttr.site_label || websiteAttr.landing_page || websiteAttr.site_key) && (
                    <p className="crm-meta-responses-form-name">
                      {[websiteAttr.site_label || websiteAttr.site_key, websiteAttr.landing_page]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </div>
                <span className="crm-meta-readonly-badge">
                  <Lock size={11} aria-hidden="true" /> Read-only
                </span>
              </div>

              {websiteAttr.custom_fields.length > 0 && (
                <dl className="crm-meta-responses-list">
                  {websiteAttr.custom_fields.map((item, idx) => (
                    <div className="crm-meta-response-item" key={`${item.label}-${idx}`}>
                      <dt>{item.label}</dt>
                      <dd>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {(websiteAttr.specialization_pool ||
                websiteAttr.campaign ||
                websiteAttr.utm_source ||
                websiteAttr.utm_medium ||
                websiteAttr.utm_campaign ||
                websiteAttr.utm_content ||
                websiteAttr.utm_term ||
                websiteAttr.page_url) && (
                <div className="crm-meta-responses-context">
                  {websiteAttr.specialization_pool && <span>Pool: {websiteAttr.specialization_pool}</span>}
                  {websiteAttr.campaign && <span>Campaign: {websiteAttr.campaign}</span>}
                  {websiteAttr.utm_source && <span>UTM Source: {websiteAttr.utm_source}</span>}
                  {websiteAttr.utm_medium && <span>UTM Medium: {websiteAttr.utm_medium}</span>}
                  {websiteAttr.utm_campaign && websiteAttr.utm_campaign !== websiteAttr.campaign && (
                    <span>UTM Campaign: {websiteAttr.utm_campaign}</span>
                  )}
                  {websiteAttr.utm_content && <span>UTM Content: {websiteAttr.utm_content}</span>}
                  {websiteAttr.utm_term && <span>UTM Term: {websiteAttr.utm_term}</span>}
                  {websiteAttr.page_url && (
                    <a
                      href={websiteAttr.page_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: '#0d9488', textDecoration: 'underline' }}
                    >
                      Landing page
                    </a>
                  )}
                </div>
              )}
            </section>
          );
        })()}

        {detail ? (
          <LeadNotesTimeline
            notes={leadNotes}
            loading={loadingNotes}
            loadError={notesError}
            legacyEditableNotes={initial.notes}
            profiles={profiles}
            onAddNote={onAddNote}
          />
        ) : (
          <label className="notes-field">
            Initial internal note (optional)
            <textarea
              rows={3}
              value={form.notes}
              onChange={(event) => update('notes', event.target.value)}
              placeholder="Add an initial note by typing or dictating (e.g. Wispr Flow)…"
            />
          </label>
        )}

        {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}

        {!detail && duplicateMatches.length > 0 && (
          <div
            role="alert"
            style={{
              background: '#fffbeb',
              border: '1px solid #f59e0b',
              borderRadius: 8,
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              color: '#78350f',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <CircleAlert size={17} style={{ flexShrink: 0, marginTop: 2, color: '#d97706' }} />
              <div>
                <strong style={{ display: 'block', marginBottom: 2 }}>
                  Possible duplicate lead detected
                </strong>
                <span>
                  A potentially matching active lead from the last {DEFAULT_MANUAL_ENRICH_WINDOW_DAYS} days already exists with the same name, phone number, and compatible service. Review it below, cancel if it is the same enquiry, or proceed to create a new lead.
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {duplicateMatches.map((match) => (
                <div
                  key={match.id}
                  style={{
                    background: '#ffffff',
                    border: '1px solid #fde68a',
                    borderRadius: 6,
                    padding: '8px 10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong style={{ color: '#1f2937' }}>{match.name}</strong>
                    <span style={{ color: '#6b7280', marginLeft: 8 }}>
                      {match.service} · {statusLabel(match.status)} · {formatReceived(match.created_at)}
                    </span>
                  </div>
                  {onOpenExisting && (
                    <button
                      type="button"
                      className="outline-button"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => onOpenExisting(match)}
                      disabled={saving}
                    >
                      Open existing lead
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="outline-button"
                onClick={() => setDuplicateMatches([])}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="lime-button"
                onClick={handleConfirmDuplicateCreate}
                disabled={saving}
              >
                {saving ? 'Creating…' : 'Create new lead anyway'}
              </button>
            </div>
          </div>
        )}

        <div className="drawer-footer-spread">
          {isAdmin && detail && onDelete && lead?.id ? (
            <button
              type="button"
              className="danger-button"
              onClick={() => setShowDeleteConfirm(true)}
              disabled={saving || deleting}
            >
              <Trash2 size={15} /> Delete lead
            </button>
          ) : <div />}

          <div className="drawer-footer-actions">
            <button type="button" className="outline-button" onClick={onClose} disabled={saving || deleting}>Cancel</button>
            <button className="lime-button" disabled={saving || deleting}>
              {saving ? 'Saving…' : <>{detail ? 'Save changes' : 'Create lead'} <ArrowUpRight size={17} /></>}
            </button>
          </div>
        </div>
      </form>

      {/* Call History Timeline */}
      {detail && lead && (
        <section className="call-history-section">
          <div className="call-history-heading">
            <h3><History size={16} style={{ marginRight: 6, verticalAlign: -2 }} /> Call History & Interactions</h3>
            <span>{callLogs.length} logged</span>
          </div>

          {loadingLogs ? (
            <div style={{ textAlign: 'center', padding: '16px', color: '#8c9388', fontSize: 12 }}>Loading call history…</div>
          ) : callLogs.length === 0 ? (
            <div style={{ padding: '16px', background: '#ffffff', border: '1px dashed #dadad2', borderRadius: 6, textAlign: 'center', color: '#77796f', fontSize: 12 }}>
              No call attempts or callbacks logged yet. Use the action buttons above after calling the lead.
            </div>
          ) : (
            <div className="call-timeline">
              {callLogs.map((log) => {
                const salespersonName = profiles.find((p) => p.id === log.salesperson_id)?.full_name || 'Salesperson';
                const isOutgoing = log.interaction_type === 'outgoing';
                const isAttended = log.call_result === 'attended';
                const isQualified = log.qualification_result === 'qualified';
                const isUnqualified = log.qualification_result === 'unqualified';

                return (
                  <div className="call-card" key={log.id}>
                    <div className="call-card-top">
                      <div className="call-card-meta">
                        <span className={`call-type-badge ${isOutgoing ? 'outgoing' : 'incoming'}`}>
                          {isOutgoing ? `Outgoing #${log.attempt_number || 1}` : 'Incoming Callback'}
                        </span>

                        {isAttended ? (
                          <span className={`call-result-badge ${isQualified ? 'attended-ok' : isUnqualified ? 'attended-unfit' : ''}`}>
                            {isQualified ? 'Attended · Qualified' : isUnqualified ? 'Attended · Unqualified' : 'Attended'}
                          </span>
                        ) : (
                          <span className={`call-result-badge ${log.call_outcome === 'signal_problem' ? 'signal' : 'ring'}`}>
                            {log.call_outcome === 'signal_problem' ? 'Signal Problem' : 'Full Ring'}
                          </span>
                        )}
                      </div>

                      <span className="call-card-date">
                        {new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(log.created_at))}
                      </span>
                    </div>

                    <div className="call-card-details">
                      <div>Logged by <strong>{salespersonName}</strong></div>
                      {log.response && <div style={{ marginTop: 4 }}><strong>Response:</strong> {log.response}</div>}
                      {log.unqualified_reason && <div style={{ marginTop: 4 }}><strong>Reason:</strong> {log.unqualified_reason} {log.unqualified_notes ? `— ${log.unqualified_notes}` : ''}</div>}
                      {log.notes && !log.response && !log.unqualified_reason && <div style={{ marginTop: 4 }}>{log.notes}</div>}
                    </div>

                    {log.scheduled_follow_up_at && (
                      <div className="call-card-followup">
                        <Clock size={12} />
                        <span>Follow-up: {formatFollowUpTime(log.scheduled_follow_up_at)}</span>
                        {log.follow_up_status && (
                          <span className={`followup-status-tag ${log.follow_up_status}`}>
                            {log.follow_up_status}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="convert-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !deleting) setShowDeleteConfirm(false); }}>
          <section className="confirm-dialog">
            <div className="confirm-icon" style={{ background: '#fae7e3', color: '#99544a' }}>
              <Trash2 size={24} />
            </div>
            <h3>Delete this lead?</h3>
            <p className="confirm-subtitle">
              This lead will be moved to <strong>Deleted Leads</strong> and hidden from active pipeline views and metrics.
              You can inspect or restore it anytime from the Deleted Leads page.
            </p>
            {hasLinkedClient && (
              <div className="crm-linked-warning-box" role="alert">
                <CircleAlert size={16} />
                <div>
                  <strong>Linked client will remain in Clients</strong>
                  <p>
                    This lead has an associated client record. Moving this lead to Deleted Leads will not remove or modify that client.
                  </p>
                </div>
              </div>
            )}
            {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}
            <div className="drawer-footer">
              <button className="outline-button" onClick={() => setShowDeleteConfirm(false)} disabled={deleting}>Cancel</button>
              <button className="danger-button-filled" onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Moving…' : <>Move to Deleted Leads <Trash2 size={16} /></>}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Linked Lead Status Change Confirmation Modal */}
      {showLinkedRevertConfirm && pendingRevertForm && (
        <div
          className="convert-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) {
              setShowLinkedRevertConfirm(false);
              setPendingRevertForm(null);
            }
          }}
        >
          <section
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm status change for linked lead"
          >
            <div className="confirm-icon" style={{ background: '#fef3c7', color: '#b45309' }}>
              <CircleAlert size={24} />
            </div>
            <h3>Change status of converted lead?</h3>
            <p className="confirm-subtitle">
              This lead already has a linked client record. Changing its status will not remove or modify that client.
            </p>
            <p className="crm-linked-confirm-note">
              Only the lead status will be updated to <strong>{statusLabel(pendingRevertForm.status)}</strong>. The client record will remain in Clients.
            </p>
            {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}
            <div className="drawer-footer">
              <button
                type="button"
                className="outline-button"
                onClick={() => {
                  setShowLinkedRevertConfirm(false);
                  setPendingRevertForm(null);
                }}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="lime-button"
                onClick={handleConfirmLinkedStatusRevert}
                disabled={saving}
              >
                {saving ? 'Saving…' : 'Confirm status change'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Convert Confirmations */}
      {showConvertConfirm && (
        <div className="convert-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowConvertConfirm(false); }}>
          <section className="confirm-dialog">
            <div className="confirm-icon"><TrendingUp size={26} /></div>
            <h3>Convert this lead to a client?</h3>
            <p className="confirm-subtitle">Confirming will create a client record using the information already in this lead. The lead will be marked as Converted and preserved as a historical record.</p>
            <div className="drawer-footer">
              <button className="outline-button" onClick={() => setShowConvertConfirm(false)}>Cancel</button>
              <button className="lime-button" onClick={() => { setShowConvertConfirm(false); setShowCompleteClient(true); }}>Yes, Convert <ArrowUpRight size={17} /></button>
            </div>
          </section>
        </div>
      )}

      {showCompleteClient && (
        <div className="convert-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCompleteClient(false); }}>
          <section className="confirm-dialog confirm-dialog-wide">
            <div className="confirm-icon"><Building2 size={26} /></div>
            <h3>Complete client details</h3>
            <p className="confirm-subtitle">The lead's name, phone, email, and service will be carried over automatically. Add any additional information below.</p>
            <label className="complete-field">
              Company / business name (optional)
              <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="e.g. Acme Corporation" />
            </label>
            {error && <div className="auth-message"><CircleAlert size={16} />{error}</div>}
            <div className="drawer-footer">
              <button className="outline-button" onClick={() => setShowCompleteClient(false)} disabled={converting}>Back</button>
              <button className="lime-button" onClick={handleConvert} disabled={converting}>{converting ? 'Converting…' : <>Create client <ArrowUpRight size={17} /></>}</button>
            </div>
          </section>
        </div>
      )}

      {/* Step-by-Step Call Workflow Modal */}
      {callWorkflowMode && lead && onSaveCallLog && (
        <CallWorkflowModal
          lead={lead}
          profile={profile}
          mode={callWorkflowMode}
          existingLogs={callLogs}
          unqualifiedReasonOptions={unqualifiedReasonOptions}
          getLocalTodayDate={getLocalTodayDate}
          formatFollowUpTime={formatFollowUpTime}
          friendlyError={friendlyError}
          onClose={() => setCallWorkflowMode(null)}
          onSave={async (logPayload, leadUpdates) => {
            await onSaveCallLog(logPayload, leadUpdates);
            setForm((current) => ({
              ...current,
              ...(leadUpdates.status ? { status: leadUpdates.status } : {}),
              ...(leadUpdates.follow_up_date !== undefined ? { follow_up_date: leadUpdates.follow_up_date } : {}),
            }));
            setCallWorkflowMode(null);
          }}
        />
      )}
    </section>
  </div>;
}

function ConvertedLeadsView({ leads, clients, profiles, onClose, onOpenClient }: { leads: Lead[]; clients: Client[]; profiles: Profile[]; onClose: () => void; onOpenClient: (client: Client) => void }) {
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}><section className="lead-drawer"><div className="drawer-header"><div><p className="eyebrow">Conversion history</p><h2>Converted leads</h2></div><button className="close-button" onClick={onClose}><X size={20} /></button></div>
    <div className="converted-list">{leads.length === 0 ? <div className="data-state" style={{ minHeight: 200 }}><div className="empty-icon"><TrendingUp size={22} /></div><h3>No converted leads yet</h3><p>Converted leads will appear here with their client links.</p></div>
     : leads.map((lead) => { const client = clients.find((c) => c.lead_id === lead.id); return <div className="converted-row" key={lead.id}><div className="converted-info"><div className="small-avatar">{lead.name.slice(0, 1).toUpperCase()}</div><div><strong>{lead.name}</strong><span>{lead.service} <i>·</i> {lead.source} <i>·</i> {profiles.find((p) => p.id === lead.assigned_to)?.full_name || 'Unassigned'}</span></div></div><div className="converted-action">{client ? <button className="text-button" onClick={() => onOpenClient(client)}>View client <ArrowUpRight size={14} /></button> : <span className="muted">No client linked</span>}<small>{formatReceived(lead.received_at)}</small></div></div>; })}</div>
  </section></div>;
}

export default App;
