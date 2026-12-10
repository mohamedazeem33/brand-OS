export const INLINE_LEAD_STATUS_OPTIONS = [
  'new',
  'contacted',
  'follow_up',
  'converted',
  'lost',
] as const;

export type InlineLeadStatus = (typeof INLINE_LEAD_STATUS_OPTIONS)[number];

export type InlineStatusLead = {
  id: string;
  status: string;
};

export type InlineStatusUpdateResult = {
  status: 'noop' | 'updated' | 'requires_conversion' | 'requires_linked_revert_confirmation';
};

export function isAllowedInlineLeadStatus(status: string): status is InlineLeadStatus {
  return (INLINE_LEAD_STATUS_OPTIONS as readonly string[]).includes(status);
}

/**
 * Returns true when a lead that already has a linked client is being changed
 * away from `converted`, which requires explicit user confirmation so the user
 * knows the client record will remain in Clients.
 */
export function requiresLinkedClientStatusChangeConfirmation(params: {
  currentStatus: string;
  nextStatus: string;
  hasLinkedClient: boolean;
}): boolean {
  return (
    params.hasLinkedClient &&
    params.currentStatus === 'converted' &&
    params.nextStatus !== 'converted'
  );
}

/**
 * Safely processes an inline status change from the Leads table.
 *
 * - Rejects `unqualified` (must go through CallWorkflowModal with reason & metadata).
 * - For `converted` without an existing linked client, delegates to the existing
 *   conversion confirmation workflow instead of directly mutating `leads.status`.
 * - When changing a lead with a linked client away from `converted` without prior
 *   confirmation, delegates to `onRequireLinkedRevertConfirmation` instead of
 *   directly mutating `leads.status`.
 * - For ordinary statuses (`new`, `contacted`, `follow_up`, `lost`) and idempotent
 *   `converted` restoration (when `hasLinkedClient` is true), updates ONLY
 *   `{ status: nextStatus }` and refreshes data without opening Lead Details.
 */
export async function executeInlineLeadStatusUpdate<T extends InlineStatusLead>(params: {
  lead: T;
  nextStatus: string;
  hasLinkedClient: boolean;
  confirmedLinkedRevert?: boolean;
  updateLeadStatusInDb: (leadId: string, patch: { status: InlineLeadStatus }) => Promise<void>;
  reloadData: () => Promise<void>;
  onRequireConversion: (lead: T) => void;
  onRequireLinkedRevertConfirmation?: (lead: T, nextStatus: InlineLeadStatus) => void;
}): Promise<InlineStatusUpdateResult> {
  const {
    lead,
    nextStatus,
    hasLinkedClient,
    confirmedLinkedRevert = false,
    updateLeadStatusInDb,
    reloadData,
    onRequireConversion,
    onRequireLinkedRevertConfirmation,
  } = params;

  if (nextStatus === lead.status) {
    return { status: 'noop' };
  }

  if (!isAllowedInlineLeadStatus(nextStatus)) {
    throw new Error('This status cannot be set from the inline dropdown.');
  }

  if (nextStatus === 'converted' && !hasLinkedClient) {
    onRequireConversion(lead);
    return { status: 'requires_conversion' };
  }

  if (
    !confirmedLinkedRevert &&
    onRequireLinkedRevertConfirmation &&
    requiresLinkedClientStatusChangeConfirmation({
      currentStatus: lead.status,
      nextStatus,
      hasLinkedClient,
    })
  ) {
    onRequireLinkedRevertConfirmation(lead, nextStatus);
    return { status: 'requires_linked_revert_confirmation' };
  }

  await updateLeadStatusInDb(lead.id, { status: nextStatus });
  await reloadData();
  return { status: 'updated' };
}
