import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, IndianRupee, UserRound, X } from 'lucide-react';
import type { ClientProfile, ClientRecord } from '@/components/clients/ClientsView';
import { ClientFinanceTab } from '@/components/clients/ClientFinanceTab';

export type ClientModalForm = Omit<
  ClientRecord,
  'id' | 'created_by' | 'created_at' | 'updated_at' | 'lead_id'
>;

type ClientCreateModalProps = {
  profiles: ClientProfile[];
  profile: ClientProfile;
  emptyClientForm: ClientModalForm;
  sources: readonly string[];
  clientStatuses: readonly ClientRecord['status'][];
  clientStatusLabels: Record<ClientRecord['status'], string>;
  friendlyError: () => string;
  onClose: () => void;
  onSave: (form: ClientModalForm) => Promise<void>;
};

export function ClientCreateModal({
  profiles,
  profile,
  emptyClientForm,
  sources,
  clientStatuses,
  clientStatusLabels,
  friendlyError,
  onClose,
  onSave,
}: ClientCreateModalProps) {
  const [form, setForm] = useState<ClientModalForm>({
    ...emptyClientForm,
    assigned_to: profile.role === 'admin' ? null : profile.id,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  const update = <K extends keyof ClientModalForm>(key: K, value: ClientModalForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave(form);
    } catch {
      setError(friendlyError());
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="crm-client-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <section
        className="crm-client-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Add a client"
      >
        <header className="crm-client-modal-header">
          <div>
            <p className="crm-client-modal-eyebrow">New client</p>
            <h2 className="crm-client-modal-title">Add a client</h2>
          </div>
          <button
            type="button"
            className="crm-client-modal-close"
            aria-label="Close modal"
            onClick={onClose}
            disabled={saving}
          >
            <X size={19} />
          </button>
        </header>

        <form className="crm-client-modal-form" onSubmit={submit}>
          <div className="crm-client-modal-grid">
            <label className="crm-client-modal-field">
              <span>Full name *</span>
              <input
                value={form.name}
                onChange={(e) => update('name', e.target.value)}
                placeholder="e.g. Ahmed Khan"
                required
              />
            </label>
            <label className="crm-client-modal-field">
              <span>Company / business</span>
              <input
                value={form.company_name ?? ''}
                onChange={(e) => update('company_name', e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label className="crm-client-modal-field">
              <span>Phone number *</span>
              <input
                value={form.phone}
                onChange={(e) => update('phone', e.target.value)}
                placeholder="+91 98765 43210"
                required
              />
            </label>
            <label className="crm-client-modal-field">
              <span>Email address</span>
              <input
                type="email"
                value={form.email ?? ''}
                onChange={(e) => update('email', e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label className="crm-client-modal-field">
              <span>Service</span>
              <input
                value={form.service}
                onChange={(e) => update('service', e.target.value)}
                placeholder="e.g. Performance Marketing"
              />
            </label>
            <label className="crm-client-modal-field">
              <span>Lead source</span>
              <select
                value={form.source}
                onChange={(e) => update('source', e.target.value as ClientRecord['source'])}
              >
                {sources.slice(1).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="crm-client-modal-field">
              <span>Assigned salesperson</span>
              {profile.role === 'admin' ? (
                <select
                  value={form.assigned_to ?? ''}
                  onChange={(e) => update('assigned_to', e.target.value || null)}
                >
                  <option value="">Unassigned</option>
                  {profiles.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.full_name}
                    </option>
                  ))}
                </select>
              ) : (
                <select value={profile.id} disabled>
                  <option value={profile.id}>{profile.full_name} (You)</option>
                </select>
              )}
            </label>
            <label className="crm-client-modal-field">
              <span>Client status</span>
              <select
                value={form.status}
                onChange={(e) => update('status', e.target.value as ClientRecord['status'])}
              >
                {clientStatuses.map((s) => (
                  <option key={s} value={s}>
                    {clientStatusLabels[s]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="crm-client-modal-field">
            <span>Internal notes</span>
            <textarea
              rows={4}
              value={form.notes}
              onChange={(e) => update('notes', e.target.value)}
              placeholder="Add helpful client context…"
            />
          </label>

          {error && (
            <div className="crm-client-modal-error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="crm-client-modal-footer">
            <button
              type="button"
              className="crm-clients-secondary-btn"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="crm-clients-primary-btn" disabled={saving}>
              {saving ? 'Saving…' : 'Create client'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

type ClientDetailModalProps = {
  client: ClientRecord;
  profiles: ClientProfile[];
  profile: ClientProfile;
  sources: readonly string[];
  clientStatuses: readonly ClientRecord['status'][];
  clientStatusLabels: Record<ClientRecord['status'], string>;
  formatReceived: (value: string) => string;
  friendlyError: () => string;
  onClose: () => void;
  onSave: (form: ClientModalForm) => Promise<void>;
};

function toFormState(client: ClientRecord): ClientModalForm {
  return {
    name: client.name,
    company_name: client.company_name,
    phone: client.phone,
    email: client.email,
    service: client.service,
    source: client.source,
    assigned_to: client.assigned_to,
    status: client.status,
    notes: client.notes,
  };
}

export function ClientDetailModal({
  client,
  profiles,
  profile,
  sources,
  clientStatuses,
  clientStatusLabels,
  formatReceived,
  friendlyError,
  onClose,
  onSave,
}: ClientDetailModalProps) {
  const [activeTab, setActiveTab] = useState<'overview' | 'finance'>('overview');
  const [financeBusy, setFinanceBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<ClientModalForm>(() => toFormState(client));

  // Sync form cleanly whenever the selected client record changes (prevents stale form state)
  useEffect(() => {
    setForm(toFormState(client));
    setError('');
  }, [client]);

  // Reset active tab and edit mode when switching to a different client
  useEffect(() => {
    setActiveTab('overview');
    setEditing(false);
    setFinanceBusy(false);
  }, [client.id]);

  const modalLocked = saving || financeBusy;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !modalLocked) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [modalLocked, onClose]);

  const update = <K extends keyof ClientModalForm>(key: K, value: ClientModalForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave(form);
      setEditing(false);
    } catch {
      setError(friendlyError());
    } finally {
      setSaving(false);
    }
  };

  const handleCancelEdit = () => {
    setForm(toFormState(client));
    setError('');
    setEditing(false);
  };

  const assigneeName = profiles.find((p) => p.id === client.assigned_to)?.full_name || 'Unassigned';

  return (
    <div
      className="crm-client-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !modalLocked) onClose();
      }}
    >
      <section
        className={`crm-client-modal${activeTab === 'finance' ? ' crm-client-modal-finance' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={client.name}
      >
        <header className="crm-client-modal-header">
          <div className="crm-client-modal-identity">
            <div className="crm-client-modal-title-row">
              <h2 className="crm-client-modal-title">{client.name}</h2>
              <span className={`crm-clients-status-pill ${client.status}`}>
                {clientStatusLabels[client.status]}
              </span>
            </div>
            {(client.company_name || client.lead_id) && (
              <p className="crm-client-modal-sub">
                {client.company_name && <span>{client.company_name}</span>}
                {client.company_name && client.lead_id && <span aria-hidden="true">·</span>}
                {client.lead_id && (
                  <span className="crm-client-modal-lead-note">Converted from lead</span>
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            className="crm-client-modal-close"
            aria-label="Close modal"
            onClick={onClose}
            disabled={modalLocked}
          >
            <X size={19} />
          </button>
        </header>

        <div className="crm-client-modal-tabs" role="tablist" aria-label="Client sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`crm-client-modal-tab ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
            disabled={modalLocked}
          >
            <UserRound size={15} aria-hidden="true" />
            <span>Overview</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'finance'}
            className={`crm-client-modal-tab ${activeTab === 'finance' ? 'active' : ''}`}
            onClick={() => {
              setEditing(false);
              setActiveTab('finance');
            }}
            disabled={modalLocked}
          >
            <IndianRupee size={15} aria-hidden="true" />
            <span>Finance</span>
          </button>
        </div>

        {activeTab === 'finance' ? (
          <ClientFinanceTab
            client={client}
            profiles={profiles}
            friendlyError={friendlyError}
            onBusyChange={setFinanceBusy}
          />
        ) : !editing ? (
          <div className="crm-client-modal-view">
            <dl className="crm-client-modal-info-grid">
              <div className="crm-client-modal-info-item">
                <dt>Phone</dt>
                <dd>{client.phone}</dd>
              </div>
              <div className="crm-client-modal-info-item">
                <dt>Email</dt>
                <dd>{client.email || <span className="crm-clients-muted">Not provided</span>}</dd>
              </div>
              <div className="crm-client-modal-info-item">
                <dt>Service</dt>
                <dd>{client.service}</dd>
              </div>
              <div className="crm-client-modal-info-item">
                <dt>Lead source</dt>
                <dd>{client.source}</dd>
              </div>
              <div className="crm-client-modal-info-item">
                <dt>Assigned salesperson</dt>
                <dd>{assigneeName}</dd>
              </div>
              <div className="crm-client-modal-info-item">
                <dt>Created</dt>
                <dd>{formatReceived(client.created_at)}</dd>
              </div>
            </dl>

            {client.notes && (
              <div className="crm-client-modal-notes">
                <p className="crm-client-modal-notes-label">Internal notes</p>
                <p className="crm-client-modal-notes-body">{client.notes}</p>
              </div>
            )}

            <div className="crm-client-modal-footer">
              <button type="button" className="crm-clients-secondary-btn" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="crm-clients-primary-btn"
                onClick={() => setEditing(true)}
              >
                Edit client
              </button>
            </div>
          </div>
        ) : (
          <form className="crm-client-modal-form" onSubmit={submit}>
            <div className="crm-client-modal-grid">
              <label className="crm-client-modal-field">
                <span>Full name *</span>
                <input
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                  required
                />
              </label>
              <label className="crm-client-modal-field">
                <span>Company / business</span>
                <input
                  value={form.company_name ?? ''}
                  onChange={(e) => update('company_name', e.target.value)}
                  placeholder="Optional"
                />
              </label>
              <label className="crm-client-modal-field">
                <span>Phone number *</span>
                <input
                  value={form.phone}
                  onChange={(e) => update('phone', e.target.value)}
                  required
                />
              </label>
              <label className="crm-client-modal-field">
                <span>Email address</span>
                <input
                  type="email"
                  value={form.email ?? ''}
                  onChange={(e) => update('email', e.target.value)}
                  placeholder="Optional"
                />
              </label>
              <label className="crm-client-modal-field">
                <span>Service</span>
                <input
                  value={form.service}
                  onChange={(e) => update('service', e.target.value)}
                />
              </label>
              <label className="crm-client-modal-field">
                <span>Lead source</span>
                <select
                  value={form.source}
                  onChange={(e) => update('source', e.target.value as ClientRecord['source'])}
                >
                  {sources.slice(1).map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label className="crm-client-modal-field">
                <span>Assigned salesperson</span>
                {profile.role === 'admin' ? (
                  <select
                    value={form.assigned_to ?? ''}
                    onChange={(e) => update('assigned_to', e.target.value || null)}
                  >
                    <option value="">Unassigned</option>
                    {profiles.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select value={profile.id} disabled>
                    <option value={profile.id}>{profile.full_name} (You)</option>
                  </select>
                )}
              </label>
              <label className="crm-client-modal-field">
                <span>Client status</span>
                <select
                  value={form.status}
                  onChange={(e) => update('status', e.target.value as ClientRecord['status'])}
                >
                  {clientStatuses.map((s) => (
                    <option key={s} value={s}>
                      {clientStatusLabels[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="crm-client-modal-field">
              <span>Internal notes</span>
              <textarea
                rows={4}
                value={form.notes}
                onChange={(e) => update('notes', e.target.value)}
                placeholder="Add helpful client context…"
              />
            </label>

            {error && (
              <div className="crm-client-modal-error" role="alert">
                <CircleAlert size={16} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="crm-client-modal-footer">
              <button
                type="button"
                className="crm-clients-secondary-btn"
                onClick={handleCancelEdit}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="crm-clients-primary-btn" disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
