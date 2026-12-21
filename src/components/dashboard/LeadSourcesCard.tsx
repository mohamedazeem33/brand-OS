import { CheckCircle2, PieChart } from 'lucide-react';

type LeadSourcesCardProps = {
  leads: { source: string }[];
};

const DASHBOARD_SOURCES: { source: string; barClass: string }[] = [
  { source: 'Meta Ads', barClass: 'bar-meta' },
  { source: 'Website', barClass: 'bar-website' },
  { source: 'Referral', barClass: 'bar-referral' },
  { source: 'Phone Call', barClass: 'bar-phone' },
  { source: 'Other', barClass: 'bar-other' },
];

export function LeadSourcesCard({ leads }: LeadSourcesCardProps) {
  const counts = DASHBOARD_SOURCES.map(({ source, barClass }) => ({
    source,
    barClass,
    count: leads.filter((lead) => lead.source === source).length,
  }));

  const maxCount = Math.max(...counts.map((item) => item.count), 1);
  const sourcesList = counts.map((item) => ({
    ...item,
    barWidth: item.count > 0 ? Math.max(8, Math.round((item.count / maxCount) * 86)) : 0,
  }));

  return (
    <section className="crm-dash-card crm-dash-sources-card">
      <div className="crm-dash-card-header">
        <div className="crm-dash-card-title-wrap">
          <span className="crm-dash-card-title-icon" aria-hidden="true">
            <PieChart size={18} strokeWidth={2.2} />
          </span>
          <h2 className="crm-dash-card-title">Lead sources</h2>
        </div>
      </div>

      <div className="crm-dash-source-list">
        {sourcesList.map(({ source, barClass, count, barWidth }) => (
          <div className="crm-dash-source-row" key={source}>
            <span className="crm-dash-source-label">{source}</span>
            <div className="crm-dash-bar-track" aria-hidden="true">
              <div
                className={`crm-dash-bar-fill ${barClass}`}
                style={{ width: `${barWidth}%` }}
              />
            </div>
            <span className="crm-dash-source-count">{count}</span>
          </div>
        ))}
      </div>

      <div className="crm-dash-source-footer-wrap">
        <div className="crm-dash-source-callout">
          <CheckCircle2 size={16} className="crm-dash-source-callout-icon" aria-hidden="true" />
          <span>Meta Ads is locked for automatic leads</span>
        </div>
      </div>
    </section>
  );
}
