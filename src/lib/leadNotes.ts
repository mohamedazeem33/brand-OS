export type LeadNote = {
  id: string;
  lead_id: string;
  author_id: string;
  content: string;
  created_at: string;
};

export type LeadNoteAuthor = {
  id: string;
  full_name: string;
};

export function isValidLeadNoteContent(value: string): boolean {
  return value.trim().length > 0;
}

export function sortLeadNotesNewestFirst<T extends Pick<LeadNote, 'created_at'>>(notes: readonly T[]): T[] {
  return [...notes].sort((a, b) => {
    const timeA = new Date(a.created_at).getTime();
    const timeB = new Date(b.created_at).getTime();
    if (Number.isNaN(timeA) && Number.isNaN(timeB)) return 0;
    if (Number.isNaN(timeA)) return 1;
    if (Number.isNaN(timeB)) return -1;
    return timeB - timeA;
  });
}

export function formatLeadNoteTimestamp(isoString: string): string {
  try {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return isoString;
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
  } catch {
    return isoString;
  }
}

/**
 * Serializes a lead's timestamped `lead_notes` entries (newest first) together with
 * any preserved legacy editable notes into a clean string for `clients.notes`
 * during lead-to-client conversion.
 */
export function buildClientNotesFromLead(params: {
  leadNotes: readonly LeadNote[];
  legacyEditableNotes?: string | null;
  profiles?: readonly LeadNoteAuthor[];
}): string {
  const { leadNotes, legacyEditableNotes, profiles = [] } = params;
  const sections: string[] = [];

  const sorted = sortLeadNotesNewestFirst(leadNotes);
  for (const note of sorted) {
    const trimmed = (note.content || '').trim();
    if (!trimmed) continue;
    const authorName =
      profiles.find((p) => p.id === note.author_id)?.full_name || 'Team Member';
    const stamp = formatLeadNoteTimestamp(note.created_at);
    sections.push(`[${stamp} · ${authorName}]\n${trimmed}`);
  }

  const legacyTrimmed = (legacyEditableNotes || '').trim();
  if (legacyTrimmed) {
    sections.push(
      sections.length > 0
        ? `[Earlier Note (Legacy)]\n${legacyTrimmed}`
        : legacyTrimmed,
    );
  }

  return sections.join('\n\n');
}
