export type LeadQuickFilter =
  | 'all'
  | 'new'
  | 'active'
  | 'contacted_follow_up'
  | 'follow_ups'
  | 'converted';

export type FilterableLead = {
  status: string;
};

/**
 * Returns true when a lead is still uncontacted (`status === 'new'`),
 * regardless of when it was received or created.
 */
export function isNewUncontactedLead(lead: FilterableLead): boolean {
  return lead.status === 'new';
}

/**
 * Returns true when a lead counts toward the Dashboard "Total active leads"
 * metric (`contacted` or `follow_up`). Excludes `new`, `converted`, `lost`,
 * and `unqualified`.
 */
export function isDashboardActiveLead(lead: FilterableLead): boolean {
  return lead.status === 'contacted' || lead.status === 'follow_up';
}

/**
 * Returns true when a lead matches the Leads page "Active leads" quick filter
 * (`new`, `contacted`, or `follow_up`).
 */
export function isActiveQuickFilterLead(lead: FilterableLead): boolean {
  return lead.status === 'new' || lead.status === 'contacted' || lead.status === 'follow_up';
}

/**
 * Evaluates whether a lead matches the selected Leads page quick filter.
 */
export function matchesLeadQuickFilter<T extends FilterableLead>(
  lead: T,
  quickFilter: LeadQuickFilter,
  isFollowUpDueFn: (lead: T) => boolean,
): boolean {
  if (quickFilter === 'new') return isNewUncontactedLead(lead);
  if (quickFilter === 'active') return isActiveQuickFilterLead(lead);
  if (quickFilter === 'contacted_follow_up') return isDashboardActiveLead(lead);
  if (quickFilter === 'follow_ups') return isFollowUpDueFn(lead);
  if (quickFilter === 'converted') return lead.status === 'converted';
  return true;
}

/**
 * Computes quick-filter counts for both the Dashboard metrics and the Leads
 * page quick-filter pills so every displayed count matches its filtered rows.
 */
export function computeLeadQuickFilterCounts<T extends FilterableLead>(
  leads: T[],
  isFollowUpDueFn: (lead: T) => boolean,
): Record<LeadQuickFilter, number> {
  return {
    all: leads.length,
    new: leads.filter(isNewUncontactedLead).length,
    active: leads.filter(isActiveQuickFilterLead).length,
    contacted_follow_up: leads.filter(isDashboardActiveLead).length,
    follow_ups: leads.filter(isFollowUpDueFn).length,
    converted: leads.filter((lead) => lead.status === 'converted').length,
  };
}

/**
 * Computes the Dashboard "Total active leads" count (`contacted` & `follow_up`).
 */
export function countDashboardActiveLeads(leads: FilterableLead[]): number {
  return leads.filter(isDashboardActiveLead).length;
}
