import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CircleAlert,
  Copy,
  Mail,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';

export type TeamSalesSpecialization = 'performance_marketing' | 'personal_branding' | 'both';

export type TeamProfile = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  specialization?: TeamSalesSpecialization | null;
};

export type TeamConfirmAction = 'set_role' | 'set_specialization' | 'toggle_active' | 'delete_employee';

export type TeamConfirmState = {
  profile: TeamProfile;
  action: TeamConfirmAction;
  newRole?: string;
  newSpecialization?: TeamSalesSpecialization | null;
  newActive?: boolean;
};

export const teamRoles: { id: string; label: string }[] = [
  { id: 'sales', label: 'Sales' },
  { id: 'editor', label: 'Editor' },
  { id: 'script_writer', label: 'Script Writer' },
  { id: 'social_media_manager', label: 'Social Media Manager' },
  { id: 'finance', label: 'Finance' },
  { id: 'employee', label: 'Employee' },
];

export const roleLabels: Record<string, string> = Object.fromEntries(
  teamRoles.map((r) => [r.id, r.label]),
);

export async function callTeamAdmin(
  action: 'create' | TeamConfirmAction,
  payload: Record<string, unknown>,
) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('You are not signed in. Please sign in to continue.');
  const method = action === 'create' ? 'POST' : action === 'delete_employee' ? 'DELETE' : 'PATCH';
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/team-admin`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(action === 'create' ? payload : { action, ...payload }),
  });
  if (!response.ok) {
    let message = `Request failed (${response.status} ${response.statusText || 'Error'}).`;
    try {
      const body = await response.json();
      if (body?.error) message = body.error;
      else if (body?.message) message = body.message;
    } catch {
      try {
        const text = await response.text();
        if (text && text.length < 200) message = text;
      } catch {
        /* ignore */
      }
    }
    throw new Error(message);
  }
  return (await response.json()) as {
    method?: 'invite' | 'temp_password';
    temp_password?: string;
    success?: boolean;
    message?: string;
    specialization?: TeamSalesSpecialization | null;
  };
}

// ============================================================================
// ADD EMPLOYEE MODAL
// ============================================================================

export function AddEmployeeModal({
  salesSpecializations,
  friendlyError,
  onClose,
  onCreated,
}: {
  salesSpecializations: readonly { id: TeamSalesSpecialization; label: string }[];
  friendlyError: () => string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(teamRoles[0].id);
  const [specialization, setSpecialization] = useState<TeamSalesSpecialization | ''>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ method: string; temp_password?: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const handleDismiss = () => {
    if (saving) return;
    if (result) onCreated();
    else onClose();
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        if (result) onCreated();
        else onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, result, onClose, onCreated]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    setResult(null);
    try {
      const res = await callTeamAdmin('create', {
        full_name: fullName,
        email,
        role,
        specialization: role === 'sales' ? specialization || null : null,
        app_url: window.location.origin,
      });
      setResult({ method: res.method ?? 'invite', temp_password: res.temp_password });
    } catch (e) {
      setError(e instanceof Error ? e.message : friendlyError());
    } finally {
      setSaving(false);
    }
  };

  const copyPassword = () => {
    if (!result?.temp_password) return;
    navigator.clipboard
      .writeText(result.temp_password)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return (
    <div
      className="crm-team-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) handleDismiss();
      }}
    >
      <section
        className="crm-team-modal"
        role="dialog"
        aria-modal="true"
        aria-label={result ? 'Account created' : 'Add an employee'}
      >
        <div className="crm-team-modal-header">
          <div>
            <p className="crm-team-modal-eyebrow">
              {result ? 'Employee invited' : 'New team member'}
            </p>
            <h2 className="crm-team-modal-title">
              {result ? 'Account created' : 'Add an employee'}
            </h2>
          </div>
          <button
            type="button"
            className="crm-team-modal-close"
            onClick={handleDismiss}
            disabled={saving}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {!result ? (
          <form className="crm-team-modal-form" onSubmit={submit}>
            <p className="crm-team-modal-helper">
              The employee will receive an email invitation to set their own password and sign in.
            </p>

            <div className="crm-team-modal-grid">
              <div className="crm-team-modal-field">
                <label>Full name</label>
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Sara Ahmed"
                  required
                />
              </div>

              <div className="crm-team-modal-field">
                <label>Email address</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@taha.in"
                  required
                />
              </div>

              <div className="crm-team-modal-field full">
                <label>Role</label>
                <select
                  value={role}
                  onChange={(e) => {
                    const nextRole = e.target.value;
                    setRole(nextRole);
                    if (nextRole !== 'sales') setSpecialization('');
                  }}
                >
                  {teamRoles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              {role === 'sales' && (
                <div className="crm-team-modal-field full">
                  <label>Sales specialization pool</label>
                  <select
                    value={specialization}
                    onChange={(e) => setSpecialization(e.target.value as TeamSalesSpecialization | '')}
                  >
                    <option value="">Not assigned (excluded from specialized form pools)</option>
                    {salesSpecializations.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {error && (
              <div className="crm-team-modal-error" role="alert">
                <CircleAlert size={16} />
                <span>{error}</span>
              </div>
            )}

            <div className="crm-team-modal-footer">
              <button
                type="button"
                className="crm-team-secondary-btn"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="crm-team-primary-btn" disabled={saving}>
                {saving ? 'Sending invite…' : 'Send invite'}
              </button>
            </div>
          </form>
        ) : (
          <div className="crm-team-modal-result">
            <div className={`crm-team-modal-result-card ${result.method === 'invite' ? 'ok' : 'warn'}`}>
              {result.method === 'invite' ? (
                <>
                  <Mail size={20} />
                  <div>
                    <strong>Invitation sent.</strong>
                    <span>{email} will receive an email to set their password and sign in.</span>
                  </div>
                </>
              ) : (
                <>
                  <CircleAlert size={20} />
                  <div>
                    <strong>Account created with a temporary password.</strong>
                    <span>
                      Email delivery was unavailable. Share this password once — it is not stored.
                    </span>
                  </div>
                </>
              )}
            </div>

            {result.temp_password && (
              <div className="crm-team-modal-temp-pass">
                <label>Temporary password</label>
                <div className="crm-team-modal-temp-box">
                  <code>{result.temp_password}</code>
                  <button
                    type="button"
                    onClick={copyPassword}
                    className={`crm-team-modal-copy-btn ${copied ? 'copied' : ''}`}
                  >
                    {copied ? (
                      <>
                        <Check size={14} /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={14} /> Copy
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="crm-team-modal-footer">
              <button type="button" className="crm-team-primary-btn" onClick={onCreated}>
                Done
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ============================================================================
// MANAGE EMPLOYEE MODAL (Replaces EmployeeActionDrawer)
// ============================================================================

export function ManageEmployeeModal({
  profile,
  salesSpecializations,
  onClose,
  onConfirm,
}: {
  profile: TeamProfile;
  salesSpecializations: readonly { id: TeamSalesSpecialization; label: string }[];
  onClose: () => void;
  onConfirm: (action: TeamConfirmAction, value: string | boolean | null) => void;
}) {
  const [selectedRole, setSelectedRole] = useState(profile.role);
  const [selectedSpecialization, setSelectedSpecialization] = useState<TeamSalesSpecialization | ''>(
    profile.specialization ?? '',
  );
  const currentSpec = profile.specialization ?? null;
  const nextSpec = selectedSpecialization || null;

  useEffect(() => {
    setSelectedRole(profile.role);
    setSelectedSpecialization(profile.specialization ?? '');
  }, [profile]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="crm-team-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="crm-team-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Manage ${profile.full_name}`}
      >
        <div className="crm-team-modal-header">
          <div>
            <p className="crm-team-modal-eyebrow">Manage member</p>
            <h2 className="crm-team-modal-title">{profile.full_name}</h2>
          </div>
          <button
            type="button"
            className="crm-team-modal-close"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Member & Role */}
        <div className="crm-team-modal-form">
          <p className="crm-team-modal-section-title" style={{ marginBottom: 0 }}>
            Member &amp; Role
          </p>

          <div className="crm-team-modal-field">
            <label>Email</label>
            <input value={profile.email} readOnly disabled />
          </div>

          <div className="crm-team-modal-field">
            <label>Role</label>
            <select value={selectedRole} onChange={(e) => setSelectedRole(e.target.value)}>
              {teamRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <div className="crm-team-modal-inline-actions">
            <button type="button" className="crm-team-secondary-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="crm-team-primary-btn"
              disabled={selectedRole === profile.role}
              onClick={() => onConfirm('set_role', selectedRole)}
            >
              Save role
            </button>
          </div>
        </div>

        {/* Lead Routing Pool (Sales only) */}
        {profile.role === 'sales' && (
          <div className="crm-team-modal-section">
            <p className="crm-team-modal-section-title">Lead Routing Pool</p>
            <div className="crm-team-modal-form">
              <div className="crm-team-modal-field">
                <label>Sales specialization</label>
                <select
                  value={selectedSpecialization}
                  onChange={(e) =>
                    setSelectedSpecialization(e.target.value as TeamSalesSpecialization | '')
                  }
                >
                  <option value="">Not assigned (Excluded from specialized form pools)</option>
                  {salesSpecializations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="crm-team-modal-note">
                Changes apply to future lead assignments only. Existing lead ownership is preserved.
              </p>
              <div className="crm-team-modal-inline-actions">
                <button
                  type="button"
                  className="crm-team-primary-btn"
                  disabled={nextSpec === currentSpec}
                  onClick={() => onConfirm('set_specialization', nextSpec)}
                >
                  Save specialization
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Account Access */}
        <div className="crm-team-modal-section">
          <p className="crm-team-modal-section-title">Account Access</p>
          <div className="crm-team-modal-action-box">
            <div>
              <strong>{profile.is_active ? 'Deactivate account' : 'Activate account'}</strong>
              <span>
                {profile.is_active
                  ? 'Prevent sign-in without deleting the account.'
                  : 'Allow this member to sign in again.'}
              </span>
            </div>
            <button
              type="button"
              className="crm-team-secondary-btn"
              onClick={() => onConfirm('toggle_active', !profile.is_active)}
            >
              {profile.is_active ? 'Deactivate' : 'Activate'}
            </button>
          </div>
        </div>

        {/* Danger Zone */}
        <div className="crm-team-modal-section">
          <p className="crm-team-modal-section-title danger">Danger Zone</p>
          <div className="crm-team-modal-action-box danger">
            <div>
              <strong>Permanently delete account</strong>
              <span>
                Remove employee and auth credentials. Historical leads and clients are safely preserved.
              </span>
            </div>
            <button
              type="button"
              className="crm-team-danger-outline-btn"
              onClick={() => onConfirm('delete_employee', '')}
            >
              Delete account
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

// ============================================================================
// TEAM CONFIRMATION MODAL
// ============================================================================

export function TeamConfirmModal({
  state,
  specializationLabels,
  working,
  onCancel,
  onConfirm,
}: {
  state: TeamConfirmState;
  specializationLabels: Record<TeamSalesSpecialization, string>;
  working: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !working) onCancel();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [working, onCancel]);

  if (state.action === 'delete_employee') {
    return (
      <div
        className="crm-team-modal-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !working) onCancel();
        }}
      >
        <section
          className="crm-team-modal compact"
          role="dialog"
          aria-modal="true"
          aria-label="Delete Employee Account"
        >
          <div className="crm-team-modal-danger-head">
            <AlertTriangle size={22} />
            <h3>Delete Employee Account</h3>
          </div>

          <p className="crm-team-modal-confirm-text">
            Are you sure you want to permanently delete <strong>{state.profile.full_name}</strong>?
          </p>

          <div className="crm-team-modal-summary">
            <div>
              <strong>Email:</strong> {state.profile.email}
            </div>
            <div>
              <strong>Role:</strong> {roleLabels[state.profile.role] ?? state.profile.role}
            </div>
          </div>

          <p className="crm-team-modal-note">
            This action cannot be undone. Authentication credentials and login access will be permanently removed. Assigned leads and clients will be safely unassigned or preserved.
          </p>

          <div className="crm-team-modal-footer">
            <button
              type="button"
              className="crm-team-secondary-btn"
              onClick={onCancel}
              disabled={working}
            >
              Cancel
            </button>
            <button
              type="button"
              className="crm-team-danger-btn"
              onClick={onConfirm}
              disabled={working}
            >
              {working ? 'Deleting…' : 'Delete permanently'}
            </button>
          </div>
        </section>
      </div>
    );
  }

  const text =
    state.action === 'set_role'
      ? state.newRole !== 'sales' && state.profile.specialization
        ? `Change ${state.profile.full_name}'s role to ${roleLabels[state.newRole ?? ''] ?? state.newRole}? Their current sales specialization will be cleared.`
        : `Change ${state.profile.full_name}'s role to ${roleLabels[state.newRole ?? ''] ?? state.newRole}?`
      : state.action === 'set_specialization'
      ? `Change ${state.profile.full_name}'s sales specialization to ${state.newSpecialization ? specializationLabels[state.newSpecialization] : 'Unassigned'}? Existing leads assigned to them will not change.`
      : state.newActive
      ? `Activate ${state.profile.full_name}'s account?`
      : `Deactivate ${state.profile.full_name}'s account? They will not be able to sign in.`;

  return (
    <div
      className="crm-team-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !working) onCancel();
      }}
    >
      <section
        className="crm-team-modal compact"
        role="dialog"
        aria-modal="true"
        aria-label="Confirm team member update"
      >
        <p className="crm-team-modal-confirm-text">{text}</p>
        <div className="crm-team-modal-footer">
          <button
            type="button"
            className="crm-team-secondary-btn"
            onClick={onCancel}
            disabled={working}
          >
            Cancel
          </button>
          <button
            type="button"
            className="crm-team-primary-btn"
            onClick={onConfirm}
            disabled={working}
          >
            {working ? 'Saving…' : 'Confirm'}
          </button>
        </div>
      </section>
    </div>
  );
}
