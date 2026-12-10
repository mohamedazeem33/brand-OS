import { ArrowRight, Target, TrendingUp } from 'lucide-react';

export type RecentActivityLead = {
  id: string;
  name: string;
  service: string;
  source: string;
  status: 'new' | 'contacted' | 'follow_up' | 'converted' | 'lost' | 'unqualified';
  received_at: string;
};

type RecentActivityCardProps = {
  leads: RecentActivityLead[];
  statusLabel: (status: RecentActivityLead['status']) => string;
  formatReceived: (value: string) => string;
  onOpenLeads: () => void;
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function RecentActivityCard({
  leads,
  statusLabel,
  formatReceived,
  onOpenLeads,
}: RecentActivityCardProps) {
  const recentLeads = leads.slice(0, 5);

  return (
    <section className="crm-dash-card crm-dash-activity-card">
      <div className="crm-dash-card-header">
        <div className="crm-dash-card-title-wrap">
          <span className="crm-dash-card-title-icon" aria-hidden="true">
            <TrendingUp size={18} strokeWidth={2.2} />
          </span>
          <h2 className="crm-dash-card-title">Recent lead activity</h2>
        </div>
        <button type="button" className="crm-dash-link-btn" onClick={onOpenLeads}>
          View all <ArrowRight size={15} />
        </button>
      </div>

      {recentLeads.length === 0 ? (
        <div className="crm-dash-empty">
          <div className="crm-dash-empty-icon">
            <Target size={20} />
          </div>
          <h3>No activity yet</h3>
          <p>New lead activity will appear here.</p>
        </div>
      ) : (
        <div className="crm-dash-activity-list">
          {recentLeads.map((lead) => (
            <div className="crm-dash-activity-row" key={lead.id}>
              <div className="crm-dash-activity-lead">
                <div className={`crm-dash-avatar status-${lead.status}`} aria-hidden="true">
                  {getInitials(lead.name)}
                </div>
                <div className="crm-dash-activity-copy">
                  <strong className="crm-dash-activity-name">{lead.name}</strong>
                  <span className="crm-dash-activity-meta">
                    {lead.service || 'General enquiry'}
                    <i>•</i>
                    {lead.source}
                  </span>
                </div>
              </div>

              <div className="crm-dash-activity-status">
                <span className={`crm-dash-status-pill ${lead.status}`}>
                  {statusLabel(lead.status)}
                </span>
              </div>

              <small className="crm-dash-activity-date">{formatReceived(lead.received_at)}</small>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
