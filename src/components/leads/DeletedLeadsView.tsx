import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CircleAlert,
  Clock3,
  Lock,
  Mail,
  Phone,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  Target,
  Trash2,
  TrendingUp,
  UserRound,
  X,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { resolveLeadMetaResponses } from '@/lib/metaFormResponses';
import type { LeadNote } from '@/lib/leadNotes';
import { LeadNotesTimeline } from '@/components/leads/LeadNotesTimeline';
import type {
  ArchiveLeadRecord,
  ArchiveProfileRecord,
} from '@/components/leads/UnqualifiedLeadsView';
import '@/styles/lead-archives.css';

type LinkedClientRef = {
  id: string;
  lead_id: string | null;
};

type DeletedLeadsViewProps<T extends ArchiveLeadRecord> = {
  leads: T[];
  clients: LinkedClientRef[];
  profiles: ArchiveProfileRecord[];
  loading: boolean;
  error: string;
  sources: readonly string[];
  statusLabel: (status: T['status']) => string;
  formatReceived: (value: string) => string;
  formatFollowUpTime: (value: string) => string;
  friendlyError: () => string;
  onRetry: () => void;
  onRestore: (id: string) => Promise<void>;
  onBack: () => void;
};

export function DeletedLeadsView<T extends ArchiveLeadRecord>({
  leads,
  clients,
  profiles,
  loading,
  error,
  sources,
  statusLabel,
  formatReceived,
  formatFollowUpTime,
  friendlyError,
  onRetry,
  onRestore,
  onBack,
}: DeletedLeadsViewProps<T>) {
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('All sources');
  const [selectedLead, setSelectedLead] = useState<T | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      leads.filter((lead) => {
        const matchesQuery = [lead.name, lead.phone, lead.email ?? '', lead.service]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase());
        const matchesSource = source === 'All sources' || lead.source === source;
        return matchesQuery && matchesSource;
      }),
    [leads, query, source],
  );

  const hasActiveFilters = query.trim().length > 0 || source !== 'All sources';

  const handleQuickRestore = async (e: MouseEvent, id: string) => {
    e.stopPropagation();
    setRestoringId(id);
    try {
      await onRestore(id);
    } catch {
      // handled in caller / state
    } finally {
      setRestoringId(null);
    }
  };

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
            <span className="crm-lead-archive-eyebrow deleted">
              Archive · {leads.length} deleted {leads.length === 1 ? 'record' : 'records'}
            </span>
            <h1 className="crm-lead-archive-title">Deleted leads</h1>
            <p className="crm-lead-archive-subtitle">
              Admin archive of soft-deleted leads. Original contact info, Meta lead IDs, sources, and assignments are preserved.
            </p>
          </div>
        </header>

        <div className="crm-lead-archive-toolbar">
          <div className="crm-lead-archive-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder="Search deleted leads by name, phone, email or service..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <select
            className="crm-lead-archive-select"
            aria-label="Filter by source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            {sources.map((item) => (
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
                setSource('All sources');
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
              <h3>We couldn&apos;t load deleted leads</h3>
              <p>Check your connection and try again.</p>
              <button type="button" className="crm-lead-archive-retry-btn" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : loading ? (
            <div className="crm-lead-archive-state">
              <div className="crm-lead-archive-spinner" />
              <p>Loading deleted leads…</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="crm-lead-archive-state">
              <div className="crm-lead-archive-state-icon">
                <Trash2 size={22} />
              </div>
              <h3>{leads.length === 0 ? 'No deleted leads' : 'No matching records found'}</h3>
              <p>
                {leads.length === 0
                  ? 'Deleted leads will appear here for review and restoration.'
                  : 'Try adjusting your search terms or source filter.'}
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
                      <th>Interest</th>
                      <th>Assigned to</th>
                      <th>Deleted date</th>
                      <th>Deleted by</th>
                      <th className="align-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((lead) => {
                      const deletedByName =
                        profiles.find((p) => p.id === lead.deleted_by)?.full_name || 'Admin';
                      const assigneeName =
                        profiles.find((p) => p.id === lead.assigned_to)?.full_name || 'Unassigned';
                      const isRestoring = restoringId === lead.id;
                      return (
                        <tr key={lead.id} onClick={() => setSelectedLead(lead)}>
                          <td>
                            <div className="crm-lead-archive-person">
                              <div className="crm-lead-archive-avatar deleted">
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
                            <span className="crm-lead-archive-muted">
                              {formatReceived(lead.deleted_at || lead.updated_at)}
                            </span>
                          </td>
                          <td>
                            <span className="crm-lead-archive-muted">{deletedByName}</span>
                          </td>
                          <td className="align-right">
                            <button
                              type="button"
                              className="crm-lead-archive-restore-btn"
                              onClick={(e) => handleQuickRestore(e, lead.id)}
                              disabled={isRestoring}
                            >
                              <RotateCcw size={13} />
                              <span>{isRestoring ? 'Restoring…' : 'Restore'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="crm-lead-archive-footer">
                Showing {filtered.length} of {leads.length} deleted {leads.length === 1 ? 'record' : 'records'}
              </div>
            </>
          )}
        </section>

        {selectedLead && (
          <DeletedLeadDetailModal
            lead={selectedLead}
            hasLinkedClient={clients.some((client) => client.lead_id === selectedLead.id)}
            profiles={profiles}
            statusLabel={statusLabel}
            formatReceived={formatReceived}
            formatFollowUpTime={formatFollowUpTime}
            friendlyError={friendlyError}
            onClose={() => setSelectedLead(null)}
            onRestore={async (id) => {
              await onRestore(id);
              setSelectedLead(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

export function DeletedLeadDetailModal<T extends ArchiveLeadRecord>({
  lead,
  hasLinkedClient = false,
  profiles,
  statusLabel,
  formatReceived,
  formatFollowUpTime,
  friendlyError,
  onClose,
  onRestore,
}: {
  lead: T;
  hasLinkedClient?: boolean;
  profiles: ArchiveProfileRecord[];
  statusLabel: (status: T['status']) => string;
  formatReceived: (value: string) => string;
  formatFollowUpTime: (value: string) => string;
  friendlyError: () => string;
  onClose: () => void;
  onRestore: (id: string) => Promise<void>;
}) {
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState('');
  const [leadNotes, setLeadNotes] = useState<LeadNote[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [notesError, setNotesError] = useState('');
  const deletedByName = profiles.find((p) => p.id === lead.deleted_by)?.full_name || 'Admin';
  const assigneeName = profiles.find((p) => p.id === lead.assigned_to)?.full_name || 'Unassigned';
  const legacyEditableNotes = useMemo(
    () => resolveLeadMetaResponses(lead).editableNotes,
    [lead],
  );

  useEffect(() => {
    let cancelled = false;
    setLoadingNotes(true);
    setNotesError('');
    supabase
      .from('lead_notes')
      .select('*')
      .eq('lead_id', lead.id)
      .order('created_at', { ascending: false })
      .then(({ data, error: fetchErr }) => {
        if (cancelled) return;
        if (fetchErr) {
          setNotesError('Unable to load timestamped notes.');
          setLeadNotes([]);
        } else {
          setLeadNotes((data ?? []) as LeadNote[]);
        }
        setLoadingNotes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lead.id]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !restoring) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [restoring, onClose]);

  const handleRestore = async () => {
    setRestoring(true);
    setError('');
    try {
      await onRestore(lead.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : friendlyError());
      setRestoring(false);
    }
  };

  return (
    <div
      className="crm-deleted-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !restoring) onClose();
      }}
    >
      <section
        className="crm-deleted-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Archived lead: ${lead.name}`}
      >
        <div className="crm-deleted-modal-header">
          <div>
            <p className="crm-deleted-modal-eyebrow">Archived lead record</p>
            <h2 className="crm-deleted-modal-title">{lead.name}</h2>
          </div>
          <button
            type="button"
            className="crm-deleted-modal-close"
            onClick={onClose}
            disabled={restoring}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="crm-deleted-modal-banner">
          <Trash2 size={18} />
          <div>
            <strong>This lead is soft-deleted</strong>
            <p>
              Deleted on{' '}
              {lead.deleted_at
                ? new Intl.DateTimeFormat('en-GB', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  }).format(new Date(lead.deleted_at))
                : 'N/A'}{' '}
              by {deletedByName}. It is excluded from regular pipelines and dashboard metrics.
            </p>
          </div>
        </div>

        <div className="crm-deleted-modal-grid">
          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <Phone size={13} /> Phone
            </span>
            <span className="crm-deleted-modal-value">{lead.phone}</span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <Mail size={13} /> Email
            </span>
            <span className="crm-deleted-modal-value">
              {lead.email || <span className="crm-lead-archive-muted">Not provided</span>}
            </span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <Target size={13} /> Service
            </span>
            <span className="crm-deleted-modal-value">{lead.service}</span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <Tag size={13} /> Lead source
            </span>
            <span className="crm-deleted-modal-value">
              {lead.source}
              {lead.meta_lead_id && <span className="crm-deleted-modal-meta-lock">Meta Locked</span>}
            </span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <UserRound size={13} /> Salesperson
            </span>
            <span className="crm-deleted-modal-value">{assigneeName}</span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <CalendarDays size={13} /> Received
            </span>
            <span className="crm-deleted-modal-value">{formatReceived(lead.received_at)}</span>
          </div>

          <div className="crm-deleted-modal-item">
            <span className="crm-deleted-modal-label">
              <Sparkles size={13} /> Status before deletion
            </span>
            <span className="crm-deleted-modal-value">{statusLabel(lead.status)}</span>
          </div>

          {hasLinkedClient && (
            <div className="crm-deleted-modal-item">
              <span className="crm-deleted-modal-label">
                <TrendingUp size={13} /> Linked client
              </span>
              <span className="crm-deleted-modal-value crm-deleted-modal-linked">
                Linked client in Clients
              </span>
            </div>
          )}

          {lead.next_follow_up_at && (
            <div className="crm-deleted-modal-item">
              <span className="crm-deleted-modal-label">
                <Clock3 size={13} /> Follow-up time
              </span>
              <span className="crm-deleted-modal-value">
                {formatFollowUpTime(lead.next_follow_up_at)}
              </span>
            </div>
          )}

          {lead.meta_lead_id && (
            <div className="crm-deleted-modal-item full">
              <span className="crm-deleted-modal-label">
                <Lock size={13} /> Meta Lead ID
              </span>
              <code className="crm-deleted-modal-code">{lead.meta_lead_id}</code>
            </div>
          )}
        </div>

        <div style={{ marginBottom: 16 }}>
          <LeadNotesTimeline
            notes={leadNotes}
            loading={loadingNotes}
            loadError={notesError}
            legacyEditableNotes={legacyEditableNotes}
            profiles={profiles}
            readOnly
          />
        </div>

        {error && (
          <div className="crm-deleted-modal-error" role="alert">
            <CircleAlert size={16} />
            <span>{error}</span>
          </div>
        )}

        <div className="crm-deleted-modal-footer">
          <button
            type="button"
            className="crm-deleted-modal-btn-secondary"
            onClick={onClose}
            disabled={restoring}
          >
            Close
          </button>
          <button
            type="button"
            className="crm-deleted-modal-btn-primary"
            onClick={handleRestore}
            disabled={restoring}
          >
            <RotateCcw size={15} />
            <span>{restoring ? 'Restoring…' : 'Restore lead'}</span>
          </button>
        </div>
      </section>
    </div>
  );
}
