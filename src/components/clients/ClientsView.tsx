import { useMemo, useState } from 'react';
import {
  CircleAlert,
  Plus,
  RotateCcw,
  Search,
  UsersRound,
} from 'lucide-react';
import '@/styles/clients.css';

export type ClientRecord = {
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

export type ClientProfile = {
  id: string;
  full_name: string;
  role: string;
};

type ClientsViewProps<T extends ClientRecord> = {
  clients: T[];
  profiles: ClientProfile[];
  profile: ClientProfile;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onAdd: () => void;
  onSelect: (client: T) => void;
  sources: readonly string[];
  clientStatusLabels: Record<ClientRecord['status'], string>;
  formatReceived: (value: string) => string;
};

const STATUS_TABS: { value: 'All status' | ClientRecord['status']; label: string }[] = [
  { value: 'All status', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'onboarding', label: 'Onboarding' },
  { value: 'paused', label: 'Paused' },
  { value: 'churned', label: 'Churned' },
];

export function ClientsView<T extends ClientRecord>({
  clients,
  profiles,
  profile,
  loading,
  error,
  onRetry,
  onAdd,
  onSelect,
  sources,
  clientStatusLabels,
  formatReceived,
}: ClientsViewProps<T>) {
  const isAdmin = profile.role === 'admin';
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All status' | ClientRecord['status']>('All status');
  const [sourceFilter, setSourceFilter] = useState('All sources');

  const statusCounts = useMemo(
    () => ({
      'All status': clients.length,
      active: clients.filter((c) => c.status === 'active').length,
      onboarding: clients.filter((c) => c.status === 'onboarding').length,
      paused: clients.filter((c) => c.status === 'paused').length,
      churned: clients.filter((c) => c.status === 'churned').length,
    }),
    [clients],
  );

  const filtered = useMemo(
    () =>
      clients.filter(
        (c) =>
          [c.name, c.company_name ?? '', c.phone, c.email ?? '', c.service]
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase()) &&
          (statusFilter === 'All status' || c.status === statusFilter) &&
          (sourceFilter === 'All sources' || c.source === sourceFilter),
      ),
    [clients, query, statusFilter, sourceFilter],
  );

  const hasActiveFilters =
    query.trim().length > 0 || statusFilter !== 'All status' || sourceFilter !== 'All sources';

  const handleClearFilters = () => {
    setQuery('');
    setStatusFilter('All status');
    setSourceFilter('All sources');
  };

  return (
    <div className="crm-clients">
      <div className="crm-clients-inner">
        <header className="crm-clients-header">
          <div className="crm-clients-header-copy">
            <h1 className="crm-clients-title">Client management</h1>
            <p className="crm-clients-subtitle">
              {isAdmin
                ? 'Every relationship, nurtured and accounted for.'
                : 'Your assigned client relationships.'}
            </p>
          </div>

          <button type="button" className="crm-clients-primary-btn" onClick={onAdd}>
            <Plus size={16} strokeWidth={2.4} />
            <span>Add client</span>
          </button>
        </header>

        <div className="crm-clients-controls">
          <div className="crm-clients-status-tabs" role="tablist" aria-label="Filter clients by status">
            {STATUS_TABS.map((tab) => {
              const isActive = statusFilter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`crm-clients-status-tab ${isActive ? 'active' : ''}`}
                  onClick={() => setStatusFilter(tab.value)}
                >
                  <span>{tab.label}</span>
                  <span className="crm-clients-tab-count">{statusCounts[tab.value]}</span>
                </button>
              );
            })}
          </div>

          <div className="crm-clients-toolbar">
            <div className="crm-clients-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="text"
                placeholder="Search name, company, phone, email or service..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="crm-clients-select-wrap">
              <select
                aria-label="Filter clients by source"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                {sources.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                className="crm-clients-clear-btn"
                onClick={handleClearFilters}
              >
                <RotateCcw size={14} />
                <span>Clear filters</span>
              </button>
            )}
          </div>
        </div>

        {error ? (
          <div className="crm-clients-state-card">
            <div className="crm-clients-state-icon error">
              <CircleAlert size={22} />
            </div>
            <h3>We couldn&apos;t load your clients</h3>
            <p>Check your connection and try again.</p>
            <button type="button" className="crm-clients-secondary-btn" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : loading ? (
          <div className="crm-clients-state-card">
            <div className="crm-clients-spinner" />
            <p>Loading your clients…</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="crm-clients-state-card">
            <div className="crm-clients-state-icon">
              <UsersRound size={22} />
            </div>
            <h3>{clients.length === 0 ? 'No clients yet' : 'No matching clients'}</h3>
            <p>
              {clients.length === 0
                ? 'Convert a lead or add your first client to get started.'
                : 'Adjust your search or selected filters.'}
            </p>
            {clients.length === 0 && (
              <button type="button" className="crm-clients-primary-btn" onClick={onAdd}>
                <Plus size={16} strokeWidth={2.4} />
                <span>Add client</span>
              </button>
            )}
          </div>
        ) : (
          <div className="crm-clients-grid">
            {filtered.map((client) => {
              const ownerName = profiles.find((p) => p.id === client.assigned_to)?.full_name;
              return (
                <article
                  key={client.id}
                  className="crm-clients-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelect(client)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(client);
                    }
                  }}
                >
                  <div className="crm-clients-card-top">
                    <div className="crm-clients-card-identity">
                      <h3 className="crm-clients-card-name">{client.name}</h3>
                      {client.company_name && (
                        <p className="crm-clients-card-company">{client.company_name}</p>
                      )}
                    </div>
                    <span className={`crm-clients-status-pill ${client.status}`}>
                      {clientStatusLabels[client.status]}
                    </span>
                  </div>

                  <p className="crm-clients-card-service">{client.service}</p>

                  <div className="crm-clients-card-footer">
                    <span className="crm-clients-card-meta">
                      {ownerName || <span className="crm-clients-muted">Unassigned</span>}
                      <span className="crm-clients-dot" aria-hidden="true">·</span>
                      <span>{client.source}</span>
                    </span>
                    <span className="crm-clients-card-date">
                      {formatReceived(client.created_at)}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
