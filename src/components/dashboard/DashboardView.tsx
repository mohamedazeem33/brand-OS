import { useMemo, type ReactNode } from 'react';
import { ArrowRight, Plus, Rocket } from 'lucide-react';
import {
  computeLeadQuickFilterCounts,
  countDashboardActiveLeads,
  type LeadQuickFilter,
} from '@/lib/leadFilters';
import { DashboardKpiGrid } from '@/components/dashboard/DashboardKpiGrid';
import { RecentActivityCard, type RecentActivityLead } from '@/components/dashboard/RecentActivityCard';
import { LeadSourcesCard } from '@/components/dashboard/LeadSourcesCard';
import '@/styles/dashboard.css';

export type DashboardProfile = {
  id: string;
  full_name: string;
  role: string;
};

type DashboardViewProps<T extends RecentActivityLead> = {
  leads: T[];
  profile: DashboardProfile;
  isFollowUpDue: (lead: T) => boolean;
  statusLabel: (status: T['status']) => string;
  formatReceived: (value: string) => string;
  onOpenLeads: () => void;
  onAdd: () => void;
  onNavigateFilteredLeads: (filter: LeadQuickFilter) => void;
  attendanceWidget?: ReactNode;
};

export function DashboardView<T extends RecentActivityLead>({
  leads,
  profile,
  isFollowUpDue,
  statusLabel,
  formatReceived,
  onOpenLeads,
  onAdd,
  onNavigateFilteredLeads,
  attendanceWidget,
}: DashboardViewProps<T>) {
  const isAdmin = profile.role === 'admin';
  const filterCounts = useMemo(
    () => computeLeadQuickFilterCounts(leads, isFollowUpDue),
    [leads, isFollowUpDue],
  );
  const activeCount = useMemo(() => countDashboardActiveLeads(leads), [leads]);
  const firstName = profile.full_name.split(' ')[0] || 'team';

  return (
    <div className="crm-dash">
      <div className="crm-dash-inner">
        <header className="crm-dash-header">
          <div className="crm-dash-header-copy">

            <h1 className="crm-dash-title">Good morning, {firstName}.</h1>
            <p className="crm-dash-subtitle">
              {isAdmin
                ? 'A clear view of what needs to move today.'
                : 'A clear view of your active opportunities and follow-ups.'}
            </p>
          </div>
          <button type="button" className="crm-dash-primary-btn" onClick={onAdd}>
            <Plus size={17} strokeWidth={2.5} /> Add new lead
          </button>
        </header>

        <DashboardKpiGrid
          newCount={filterCounts.new}
          activeCount={activeCount}
          followUpCount={filterCounts.follow_ups}
          convertedCount={filterCounts.converted}
          totalLeadsCount={leads.length}
          onNavigateFilteredLeads={onNavigateFilteredLeads}
        />

        {!isAdmin && attendanceWidget}

        <div className="crm-dash-grid">
          <RecentActivityCard
            leads={leads}
            statusLabel={statusLabel}
            formatReceived={formatReceived}
            onOpenLeads={onOpenLeads}
          />
          <LeadSourcesCard leads={leads} />
        </div>

        <section className="crm-dash-cta">
          <div className="crm-dash-cta-left">
            <span className="crm-dash-cta-icon" aria-hidden="true">
              <Rocket size={21} strokeWidth={2} />
            </span>
            <div>
              <p className="crm-dash-cta-eyebrow">Next move</p>
              <h2 className="crm-dash-cta-title">Keep every conversation moving forward.</h2>
            </div>
          </div>
          <button type="button" className="crm-dash-cta-btn" onClick={onOpenLeads}>
            Open lead management <ArrowRight size={16} />
          </button>
        </section>
      </div>
    </div>
  );
}
