import {
  ChevronRight,
  Clock3,
  TrendingUp,
  Trophy,
  UserRound,
} from 'lucide-react';
import type { LeadQuickFilter } from '@/lib/leadFilters';

export type DashboardKpiMetric = {
  label: string;
  value: number;
  note: string;
  accent: 'green' | 'blue' | 'orange' | 'purple';
  filter: LeadQuickFilter;
  icon: typeof UserRound;
};

type DashboardKpiGridProps = {
  newCount: number;
  activeCount: number;
  followUpCount: number;
  convertedCount: number;
  totalLeadsCount: number;
  onNavigateFilteredLeads: (filter: LeadQuickFilter) => void;
};

export function DashboardKpiGrid({
  newCount,
  activeCount,
  followUpCount,
  convertedCount,
  totalLeadsCount,
  onNavigateFilteredLeads,
}: DashboardKpiGridProps) {
  const conversionRate = totalLeadsCount ? Math.round((convertedCount / totalLeadsCount) * 100) : 0;

  const metrics: DashboardKpiMetric[] = [
    {
      label: 'New / Uncontacted Leads',
      value: newCount,
      note: 'Awaiting first status update',
      accent: 'green',
      filter: 'new',
      icon: UserRound,
    },
    {
      label: 'Total active leads',
      value: activeCount,
      note: 'Contacted & follow-up',
      accent: 'blue',
      filter: 'contacted_follow_up',
      icon: TrendingUp,
    },
    {
      label: 'Follow-ups due',
      value: followUpCount,
      note: 'Scheduled & awaiting call',
      accent: 'orange',
      filter: 'follow_ups',
      icon: Clock3,
    },
    {
      label: 'Converted leads',
      value: convertedCount,
      note: `${conversionRate}% conversion rate`,
      accent: 'purple',
      filter: 'converted',
      icon: Trophy,
    },
  ];

  return (
    <section className="crm-dash-kpi-grid" aria-label="Dashboard key metrics">
      {metrics.map(({ label, value, note, accent, filter, icon: Icon }) => (
        <div
          key={label}
          className={`crm-dash-kpi-card accent-${accent}`}
          onClick={() => onNavigateFilteredLeads(filter)}
          role="button"
          tabIndex={0}
          aria-label={`${label}: ${value}. ${note}. Open filtered leads`}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onNavigateFilteredLeads(filter);
            }
          }}
        >
          <span className="crm-dash-kpi-icon" aria-hidden="true">
            <Icon size={20} strokeWidth={2.1} />
          </span>

          <div className="crm-dash-kpi-body">
            <span className="crm-dash-kpi-label">{label}</span>
            <strong className="crm-dash-kpi-value">{value}</strong>
            <small className="crm-dash-kpi-note">{note}</small>
          </div>

          <span className="crm-dash-kpi-chevron" aria-hidden="true">
            <ChevronRight size={15} strokeWidth={2.2} />
          </span>
        </div>
      ))}
    </section>
  );
}
