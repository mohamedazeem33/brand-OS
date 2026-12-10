import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  CircleAlert,
  Lock,
  MoreHorizontal,
  RotateCcw,
  Search,
} from 'lucide-react';
import '@/styles/lead-archives.css';

export type ArchiveLeadRecord = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  source: string;
  service: string;
  assigned_to: string | null;
  status: string;
  notes: string;
  received_at: string;
  updated_at: string;
  meta_lead_id?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  next_follow_up_at?: string | null;
  unqualified_reason?: string | null;
  unqualified_at?: string | null;
};

export type ArchiveProfileRecord = {
  id: string;
  full_name: string;
};

type UnqualifiedLeadsViewProps<T extends ArchiveLeadRecord> = {
  leads: T[];
  profiles: ArchiveProfileRecord[];
  loading: boolean;
  error: string;
  reasonOptions: readonly string[];
  formatReceived: (value: string) => string;
  onRetry: () => void;
  onSelect: (lead: T) => void;
  onBack: () => void;
};

export function UnqualifiedLeadsView<T extends ArchiveLeadRecord>({
  leads,
  profiles,
  loading,
  error,
  reasonOptions,
  formatReceived,
  onRetry,
  onSelect,
  onBack,
}: UnqualifiedLeadsViewProps<T>) {
  const [query, setQuery] = useState('');
  const [reasonFilter, setReasonFilter] = useState('All reasons');

  const filtered = useMemo(
    () =>
      leads.filter((lead) => {
        const matchesQuery = [
          lead.name,
          lead.phone,
          lead.email ?? '',
          lead.service,
          lead.unqualified_reason ?? '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase());
        const matchesReason =
          reasonFilter === 'All reasons' || lead.unqualified_reason === reasonFilter;
        return matchesQuery && matchesReason;
      }),
    [leads, query, reasonFilter],
  );

  const hasActiveFilters = query.trim().length > 0 || reasonFilter !== 'All reasons';

  return (
    <div className="crm-lead-archive">
      <div className="crm-lead-archive-inner">
        <div className="crm-lead-archive-back-row">
          <button type="button" className="crm-lead-archive-back-btn" onClick={onBack}>
            <ArrowLeft size={15} />
            <span>Back to Leads</span>
          </button>
        </div>

        <header className="crm-lead-archive-header">
          <div>
            <span className="crm-lead-archive-eyebrow">
              Archive · {leads.length} unqualified {leads.length === 1 ? 'lead' : 'leads'}
            </span>
            <h1 className="crm-lead-archive-title">Unqualified leads</h1>
            <p className="crm-lead-archive-subtitle">
              Leads marked as unqualified during phone calls. Complete call records, reasons, and notes are preserved.
            </p>
          </div>
        </header>

        <div className="crm-lead-archive-toolbar">
          <div className="crm-lead-archive-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder="Search unqualified leads by name, phone, email, service or reason..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <select
            className="crm-lead-archive-select"
            aria-label="Filter by unqualified reason"
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value)}
          >
            <option value="All reasons">All reasons</option>
            {reasonOptions.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              className="crm-lead-archive-clear-btn"
              onClick={() => {
                setQuery('');
                setReasonFilter('All reasons');
              }}
            >
              <RotateCcw size={13} />
              <span>Clear filters</span>
            </button>
          )}
        </div>

        <section className="crm-lead-archive-card">
          {error ? (
            <div className="crm-lead-archive-state">
              <div className="crm-lead-archive-state-icon error">
                <CircleAlert size={22} />
              </div>
              <h3>We couldn&apos;t load unqualified leads</h3>
              <p>Check your connection and try again.</p>
              <button type="button" className="crm-lead-archive-retry-btn" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : loading ? (
            <div className="crm-lead-archive-state">
              <div className="crm-lead-archive-spinner" />
              <p>Loading unqualified leads…</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="crm-lead-archive-state">
              <div className="crm-lead-archive-state-icon">
                <Ban size={22} />
              </div>
              <h3>{leads.length === 0 ? 'No unqualified leads' : 'No matching records found'}</h3>
              <p>
                {leads.length === 0
                  ? 'Leads classified as unqualified by salespeople will appear here for audit.'
                  : 'Try adjusting your search terms or reason filter.'}
              </p>
            </div>
          ) : (
            <>
              <div className="crm-lead-archive-scroll">
                <table className="crm-lead-archive-table">
                  <thead>
                    <tr>
                      <th>Lead</th>
                      <th>Source</th>
                      <th>Service</th>
                      <th>Salesperson</th>
                      <th>Unqualified Reason</th>
                      <th>Date Unqualified</th>
                      <th className="align-right" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((lead) => {
                      const assigneeName =
                        profiles.find((p) => p.id === lead.assigned_to)?.full_name || 'Unassigned';
                      return (
                        <tr key={lead.id} onClick={() => onSelect(lead)}>
                          <td>
                            <div className="crm-lead-archive-person">
                              <div className="crm-lead-archive-avatar">
                                {lead.name.slice(0, 1).toUpperCase()}
                              </div>
                              <div>
                                <span className="crm-lead-archive-person-name">{lead.name}</span>
                                <span className="crm-lead-archive-person-phone">{lead.phone}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className="crm-lead-archive-source">
                              {lead.meta_lead_id && <Lock size={12} aria-hidden="true" />}
                              <span>{lead.source}</span>
                            </span>
                          </td>
                          <td>{lead.service}</td>
                          <td>{assigneeName}</td>
                          <td>
                            <span
                              className="crm-lead-archive-reason-pill"
                              title={lead.unqualified_reason || 'Unqualified'}
                            >
                              {lead.unqualified_reason || 'Unqualified'}
                            </span>
                          </td>
                          <td>
                            <span className="crm-lead-archive-muted">
                              {formatReceived(lead.unqualified_at || lead.updated_at)}
                            </span>
                          </td>
                          <td className="align-right">
                            <button
                              type="button"
                              className="crm-lead-archive-open-btn"
                              aria-label={`Open ${lead.name}`}
                            >
                              <MoreHorizontal size={17} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="crm-lead-archive-footer">
                Showing {filtered.length} of {leads.length} unqualified {leads.length === 1 ? 'lead' : 'leads'}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
