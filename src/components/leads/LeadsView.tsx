import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  Ban,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clock,
  Globe,
  Lock,
  MoreHorizontal,
  MoreVertical,
  PhoneCall,
  Plus,
  RotateCcw,
  Search,
  Target,
  Trash2,
  TrendingUp,
  UserPlus,
  UsersRound,
  X,
} from 'lucide-react';
import {
  computeLeadQuickFilterCounts,
  matchesLeadQuickFilter,
  type LeadQuickFilter,
} from '@/lib/leadFilters';
import {
  INLINE_LEAD_STATUS_OPTIONS,
  type InlineLeadStatus,
} from '@/lib/leadStatusActions';
import '@/styles/leads.css';

export type LeadsViewLead = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  source: 'Meta Ads' | 'Referral' | 'Phone Call' | 'Website' | 'Other';
  service: string;
  assigned_to: string | null;
  status: 'new' | 'contacted' | 'follow_up' | 'converted' | 'lost' | 'unqualified';
  follow_up_date?: string | null;
  next_follow_up_at?: string | null;
  received_at: string;
  meta_lead_id?: string | null;
};

export type LeadsViewProfile = {
  id: string;
  full_name: string;
  role: string;
};

type LeadsViewProps<T extends LeadsViewLead> = {
  leads: T[];
  profiles: LeadsViewProfile[];
  profile: LeadsViewProfile;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onAdd: () => void;
  onSelect: (lead: T) => void;
  onUpdateStatus?: (lead: T, nextStatus: InlineLeadStatus) => Promise<void>;
  quickFilter: LeadQuickFilter;
  onQuickFilterChange: (filter: LeadQuickFilter) => void;
  deletedCount?: number;
  unqualifiedCount?: number;
  onOpenDeleted?: () => void;
  onOpenUnqualified?: () => void;
  onOpenConverted?: () => void;
  sources: readonly string[];
  statuses: readonly T['status'][];
  statusLabel: (status: T['status']) => string;
  isFollowUpDue: (lead: T) => boolean;
  formatFollowUpTime: (isoString: string | null, dateOnly?: string | null) => string;
  formatReceived: (value: string) => string;
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function renderSourceIcon(source: LeadsViewLead['source'], isMetaLocked: boolean) {
  if (isMetaLocked) {
    return <Lock size={13} className="crm-leads-source-icon meta" aria-hidden="true" />;
  }
  if (source === 'Meta Ads') {
    return <Target size={13} className="crm-leads-source-icon meta" aria-hidden="true" />;
  }
  if (source === 'Referral') {
    return <UsersRound size={13} className="crm-leads-source-icon referral" aria-hidden="true" />;
  }
  if (source === 'Phone Call') {
    return <PhoneCall size={13} className="crm-leads-source-icon phone" aria-hidden="true" />;
  }
  if (source === 'Website') {
    return <Globe size={13} className="crm-leads-source-icon website" aria-hidden="true" />;
  }
  return <MoreHorizontal size={13} className="crm-leads-source-icon other" aria-hidden="true" />;
}

export function LeadsView<T extends LeadsViewLead>({
  leads,
  profiles,
  profile,
  loading,
  error,
  onRetry,
  onAdd,
  onSelect,
  onUpdateStatus,
  quickFilter,
  onQuickFilterChange,
  deletedCount = 0,
  unqualifiedCount = 0,
  onOpenDeleted,
  onOpenUnqualified,
  onOpenConverted,
  sources,
  statuses,
  statusLabel,
  isFollowUpDue,
  formatFollowUpTime,
  formatReceived,
}: LeadsViewProps<T>) {
  const isAdmin = profile.role === 'admin';
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('All sources');
  const [status, setStatus] = useState('All statuses');
  const [assignee, setAssignee] = useState('All owners');
  const [openStatusMenu, setOpenStatusMenu] = useState<{
    lead: T;
    top: number;
    left: number;
    openUpward: boolean;
  } | null>(null);
  const [savingStatusId, setSavingStatusId] = useState<string | null>(null);
  const [statusError, setStatusError] = useState('');
  const statusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openStatusMenu) return;

    const handleMouseDown = (event: globalThis.MouseEvent) => {
      const target = event.target as Node | null;
      if (statusMenuRef.current && target && statusMenuRef.current.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest('[data-status-trigger="true"]')) {
        return;
      }
      setOpenStatusMenu(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenStatusMenu(null);
      }
    };

    const handleScroll = () => {
      setOpenStatusMenu(null);
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [openStatusMenu]);

  const handleOpenStatusMenu = (event: MouseEvent<HTMLButtonElement>, lead: T) => {
    event.stopPropagation();
    if (!onUpdateStatus || savingStatusId === lead.id) return;

    if (openStatusMenu?.lead.id === lead.id) {
      setOpenStatusMenu(null);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const estimatedMenuHeight = 216;
    const estimatedMenuWidth = 176;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedMenuHeight && rect.top > estimatedMenuHeight;
    const top = openUpward ? rect.top - 6 : rect.bottom + 6;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - estimatedMenuWidth - 12));

    setOpenStatusMenu({ lead, top, left, openUpward });
  };

  const handleSelectInlineStatus = async (
    event: MouseEvent<HTMLButtonElement>,
    lead: T,
    nextStatus: InlineLeadStatus,
  ) => {
    event.stopPropagation();
    setOpenStatusMenu(null);
    if (!onUpdateStatus || nextStatus === lead.status) return;

    setSavingStatusId(lead.id);
    setStatusError('');
    try {
      await onUpdateStatus(lead, nextStatus);
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : 'Unable to update lead status. Please try again.',
      );
    } finally {
      setSavingStatusId(null);
    }
  };

  const filterCounts = useMemo(
    () => computeLeadQuickFilterCounts(leads, isFollowUpDue),
    [leads, isFollowUpDue],
  );

  const filtered = useMemo(
    () =>
      leads.filter((lead) => {
        const matchesQuery = [lead.name, lead.phone, lead.email ?? '', lead.service]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase());
        if (!matchesQuery) return false;
        if (source !== 'All sources' && lead.source !== source) return false;
        if (status !== 'All statuses' && lead.status !== status) return false;
        if (assignee !== 'All owners' && lead.assigned_to !== assignee) return false;

        if (!matchesLeadQuickFilter(lead, quickFilter, isFollowUpDue)) return false;

        return true;
      }),
    [leads, query, source, status, assignee, quickFilter, isFollowUpDue],
  );

  return (
    <div className="crm-leads">
      <div className="crm-leads-inner">
        <header className="crm-leads-header">
          <div className="crm-leads-header-copy">
            <span className="crm-leads-eyebrow-pill">
              Pipeline · {leads.length.toString().padStart(2, '0')} active records
            </span>
            <h1 className="crm-leads-title">Lead management</h1>

          </div>

          <div className="crm-leads-header-actions">
            {isAdmin && onOpenUnqualified && (
              <button type="button" className="crm-leads-secondary-btn" onClick={onOpenUnqualified}>
                <Ban size={15} />
                <span>Unqualified ({unqualifiedCount})</span>
              </button>
            )}
            {isAdmin && onOpenDeleted && (
              <button type="button" className="crm-leads-secondary-btn" onClick={onOpenDeleted}>
                <Trash2 size={15} />
                <span>Deleted leads ({deletedCount})</span>
              </button>
            )}
            {quickFilter === 'converted' && onOpenConverted && (
              <button type="button" className="crm-leads-secondary-btn" onClick={onOpenConverted}>
                <TrendingUp size={15} />
                <span>Converted client links</span>
              </button>
            )}
            <button type="button" className="crm-leads-primary-btn" onClick={onAdd}>
              <Plus size={17} strokeWidth={2.5} />
              <span>Add new lead</span>
            </button>
          </div>
        </header>

        <div className="crm-leads-quick-filters" role="group" aria-label="Lead quick filters">
          <button
            type="button"
            className={`crm-leads-qf-pill ${quickFilter === 'all' ? 'active' : ''}`}
            onClick={() => onQuickFilterChange('all')}
          >
            <span className="crm-leads-qf-icon icon-all" aria-hidden="true">
              <UsersRound size={16} />
            </span>
            <span className="crm-leads-qf-text">
              <span className="crm-leads-qf-label">All records</span>
              <b className="crm-leads-qf-count">{filterCounts.all}</b>
            </span>
          </button>

          <button
            type="button"
            className={`crm-leads-qf-pill ${quickFilter === 'new' ? 'active' : ''}`}
            onClick={() => onQuickFilterChange('new')}
          >
            <span className="crm-leads-qf-icon icon-new" aria-hidden="true">
              <UserPlus size={16} />
            </span>
            <span className="crm-leads-qf-text">
              <span className="crm-leads-qf-label">New / Uncontacted Leads</span>
              <b className="crm-leads-qf-count">{filterCounts.new}</b>
            </span>
          </button>

          <button
            type="button"
            className={`crm-leads-qf-pill ${quickFilter === 'active' ? 'active' : ''}`}
            onClick={() => onQuickFilterChange('active')}
          >
            <span className="crm-leads-qf-icon icon-active" aria-hidden="true">
              <PhoneCall size={16} />
            </span>
            <span className="crm-leads-qf-text">
              <span className="crm-leads-qf-label">Active leads</span>
              <b className="crm-leads-qf-count">{filterCounts.active}</b>
            </span>
          </button>

          {quickFilter === 'contacted_follow_up' && (
            <button
              type="button"
              className="crm-leads-qf-pill active"
              onClick={() => onQuickFilterChange('contacted_follow_up')}
            >
              <span className="crm-leads-qf-icon icon-active" aria-hidden="true">
                <Target size={16} />
              </span>
              <span className="crm-leads-qf-text">
                <span className="crm-leads-qf-label">Contacted &amp; follow-up</span>
                <b className="crm-leads-qf-count">{filterCounts.contacted_follow_up}</b>
              </span>
            </button>
          )}

          <button
            type="button"
            className={`crm-leads-qf-pill ${quickFilter === 'follow_ups' ? 'active' : ''}`}
            onClick={() => onQuickFilterChange('follow_ups')}
          >
            <span className="crm-leads-qf-icon icon-followups" aria-hidden="true">
              <CalendarDays size={16} />
            </span>
            <span className="crm-leads-qf-text">
              <span className="crm-leads-qf-label">Follow-ups due</span>
              <b className="crm-leads-qf-count">{filterCounts.follow_ups}</b>
            </span>
          </button>

          <button
            type="button"
            className={`crm-leads-qf-pill ${quickFilter === 'converted' ? 'active' : ''}`}
            onClick={() => onQuickFilterChange('converted')}
          >
            <span className="crm-leads-qf-icon icon-converted" aria-hidden="true">
              <CheckCircle2 size={16} />
            </span>
            <span className="crm-leads-qf-text">
              <span className="crm-leads-qf-label">Converted</span>
              <b className="crm-leads-qf-count">{filterCounts.converted}</b>
            </span>
          </button>
        </div>

        <div className="crm-leads-toolbar">
          <div className="crm-leads-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="text"
              placeholder="Search name, phone, email or service..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <div className="crm-leads-select-wrap">
            <select
              aria-label="Filter by source"
              value={source}
              onChange={(event) => setSource(event.target.value)}
            >
              {sources.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </div>

          <div className="crm-leads-select-wrap">
            <select
              aria-label="Filter by status"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option>All statuses</option>
              {statuses
                .filter((s) => s !== 'unqualified')
                .map((item) => (
                  <option key={item} value={item}>
                    {statusLabel(item)}
                  </option>
                ))}
            </select>
          </div>

          {isAdmin && (
            <div className="crm-leads-select-wrap crm-leads-owner-select">
              <select
                aria-label="Filter by owner"
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
              >
                <option>All owners</option>
                {profiles.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {quickFilter !== 'all' && (
            <button
              type="button"
              className="crm-leads-clear-btn"
              onClick={() => onQuickFilterChange('all')}
            >
              <RotateCcw size={14} />
              <span>Clear filter</span>
            </button>
          )}
        </div>

        {statusError && (
          <div className="crm-leads-inline-error" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <span>{statusError}</span>
            <button
              type="button"
              aria-label="Dismiss status error"
              onClick={() => setStatusError('')}
            >
              <X size={15} />
            </button>
          </div>
        )}

        {error ? (
          <div className="crm-leads-state-card">
            <div className="crm-leads-state-icon error">
              <CircleAlert size={22} />
            </div>
            <h3>We couldn&apos;t load your leads</h3>
            <p>Check your connection and try again.</p>
            <button type="button" className="crm-leads-secondary-btn" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : loading ? (
          <div className="crm-leads-state-card">
            <div className="crm-leads-spinner" />
            <p>Loading your leads…</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="crm-leads-state-card">
            <div className="crm-leads-state-icon">
              <Target size={22} />
            </div>
            <h3>{leads.length === 0 ? 'Your pipeline is clear' : 'No matching leads found'}</h3>
            <p>
              {leads.length === 0
                ? 'Add your first lead to start building momentum.'
                : 'Try adjusting your search or selected filters.'}
            </p>
            {leads.length === 0 && (
              <button type="button" className="crm-leads-primary-btn" onClick={onAdd}>
                <Plus size={16} strokeWidth={2.5} />
                <span>Add a lead</span>
              </button>
            )}
          </div>
        ) : (
          <section className="crm-leads-table-card">
            <div className="crm-leads-table-header">
              <div className="crm-leads-table-title">
                <span className="crm-leads-live-dot" aria-hidden="true" />
                <h2>Recent leads</h2>
              </div>
              <span className="crm-leads-record-count">
                {filtered.length} {filtered.length === 1 ? 'record' : 'records'}
              </span>
            </div>

            <div className="crm-leads-table-scroll">
              <table className="crm-leads-table">
                <thead>
                  <tr>
                    <th>Lead</th>
                    <th>Source</th>
                    <th>Interest</th>
                    <th>Owner</th>
                    <th>Status</th>
                    <th>Next Follow-up</th>
                    <th>Received</th>
                    <th className="crm-leads-action-col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((lead) => {
                    const due = isFollowUpDue(lead);
                    const followUpText = formatFollowUpTime(
                      lead.next_follow_up_at ?? null,
                      lead.follow_up_date ?? null,
                    );
                    const ownerName = profiles.find(
                      (person) => person.id === lead.assigned_to,
                    )?.full_name;

                    return (
                      <tr key={lead.id} onClick={() => onSelect(lead)}>
                        <td>
                          <div className="crm-leads-person">
                            <div
                              className={`crm-leads-avatar status-${lead.status}`}
                              aria-hidden="true"
                            >
                              {getInitials(lead.name)}
                            </div>
                            <div className="crm-leads-person-copy">
                              <strong>{lead.name}</strong>
                              <span>{lead.phone}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="crm-leads-source-cell">
                            {renderSourceIcon(lead.source, Boolean(lead.meta_lead_id))}
                            <span>{lead.source}</span>
                          </span>
                        </td>
                        <td className="crm-leads-interest">{lead.service}</td>
                        <td>
                          {ownerName ? (
                            <span className="crm-leads-owner">{ownerName}</span>
                          ) : (
                            <span className="crm-leads-muted">Unassigned</span>
                          )}
                        </td>
                        <td onClick={(event) => onUpdateStatus && event.stopPropagation()}>
                          {onUpdateStatus ? (
                            <button
                              type="button"
                              data-status-trigger="true"
                              className={`crm-leads-status-btn ${lead.status}`}
                              aria-haspopup="menu"
                              aria-expanded={openStatusMenu?.lead.id === lead.id}
                              aria-label={`Change status for ${lead.name} (currently ${statusLabel(lead.status)})`}
                              disabled={savingStatusId === lead.id}
                              onClick={(event) => handleOpenStatusMenu(event, lead)}
                            >
                              <span>{statusLabel(lead.status)}</span>
                              {savingStatusId === lead.id ? (
                                <span className="crm-leads-status-spinner" aria-hidden="true" />
                              ) : (
                                <ChevronDown size={12} aria-hidden="true" />
                              )}
                            </button>
                          ) : (
                            <span className={`crm-leads-status-pill ${lead.status}`}>
                              {statusLabel(lead.status)}
                            </span>
                          )}
                        </td>
                        <td>
                          {followUpText !== 'None' ? (
                            <span className={`crm-leads-followup ${due ? 'due' : ''}`}>
                              <Clock size={13} aria-hidden="true" />
                              <span>{followUpText}</span>
                            </span>
                          ) : (
                            <span className="crm-leads-muted">—</span>
                          )}
                        </td>
                        <td className="crm-leads-received">{formatReceived(lead.received_at)}</td>
                        <td className="crm-leads-action-col">
                          <button
                            type="button"
                            className="crm-leads-row-btn"
                            aria-label={`Open ${lead.name}`}
                          >
                            <MoreVertical size={17} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="crm-leads-table-footer">
              <span>
                Showing {filtered.length} of {leads.length}{' '}
                {leads.length === 1 ? 'lead' : 'leads'}
              </span>
            </div>
          </section>
        )}
      </div>

      {openStatusMenu && (
        <div
          ref={statusMenuRef}
          className="crm-leads-status-menu"
          role="menu"
          aria-label={`Select status for ${openStatusMenu.lead.name}`}
          style={{
            top: openStatusMenu.top,
            left: openStatusMenu.left,
            transform: openStatusMenu.openUpward ? 'translateY(-100%)' : undefined,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {INLINE_LEAD_STATUS_OPTIONS.map((option) => {
            const isCurrent = openStatusMenu.lead.status === option;
            return (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                className={`crm-leads-status-option ${isCurrent ? 'current' : ''}`}
                onClick={(event) => handleSelectInlineStatus(event, openStatusMenu.lead, option)}
              >
                <span className={`crm-leads-status-dot ${option}`} aria-hidden="true" />
                <span>{statusLabel(option)}</span>
                {isCurrent && <Check size={14} className="crm-leads-status-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
