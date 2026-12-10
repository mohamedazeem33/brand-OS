import { useState, type KeyboardEvent } from 'react';
import { CircleAlert, Clock3, MessageSquarePlus, StickyNote } from 'lucide-react';
import {
  formatLeadNoteTimestamp,
  isValidLeadNoteContent,
  sortLeadNotesNewestFirst,
  type LeadNote,
  type LeadNoteAuthor,
} from '@/lib/leadNotes';

type LeadNotesTimelineProps = {
  notes: LeadNote[];
  loading?: boolean;
  loadError?: string;
  legacyEditableNotes?: string;
  profiles: LeadNoteAuthor[];
  readOnly?: boolean;
  onAddNote?: (content: string) => Promise<void>;
};

export function LeadNotesTimeline({
  notes,
  loading = false,
  loadError = '',
  legacyEditableNotes = '',
  profiles,
  readOnly = false,
  onAddNote,
}: LeadNotesTimelineProps) {
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const sortedNotes = sortLeadNotesNewestFirst(notes);
  const trimmedLegacy = legacyEditableNotes.trim();
  const totalCount = sortedNotes.length + (trimmedLegacy ? 1 : 0);

  const handleSubmitNote = async () => {
    if (readOnly || !onAddNote || submitting) return;
    const trimmed = draft.trim();
    if (!isValidLeadNoteContent(trimmed)) return;

    setSubmitting(true);
    setSubmitError('');
    try {
      await onAddNote(trimmed);
      // Clear composer ONLY after a confirmed insert
      setDraft('');
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to save note. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      handleSubmitNote();
    }
  };

  return (
    <section className="crm-lead-notes-section" aria-label="Internal Notes">
      <div className="crm-lead-notes-header">
        <div className="crm-lead-notes-title">
          <StickyNote size={15} aria-hidden="true" />
          <span>Internal Notes</span>
        </div>
        <span className="crm-lead-notes-count">
          {totalCount} {totalCount === 1 ? 'note' : 'notes'}
        </span>
      </div>

      {!readOnly && onAddNote && (
        <div className="crm-lead-notes-composer">
          <textarea
            rows={3}
            className="crm-lead-notes-textarea"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (submitError) setSubmitError('');
            }}
            onKeyDown={handleKeyDown}
            disabled={submitting}
            placeholder="Add an internal note by typing or dictating (e.g. Wispr Flow)…"
            aria-label="New internal note"
          />
          {submitError && (
            <div className="crm-lead-notes-error" role="alert">
              <CircleAlert size={14} />
              <span>{submitError}</span>
            </div>
          )}
          <div className="crm-lead-notes-composer-footer">
            <span className="crm-lead-notes-hint">
              Saved with timestamp and your name · Never auto-submitted
            </span>
            <button
              type="button"
              className="crm-lead-notes-add-btn"
              disabled={submitting || !isValidLeadNoteContent(draft)}
              onClick={handleSubmitNote}
            >
              <MessageSquarePlus size={14} />
              <span>{submitting ? 'Adding…' : 'Add Note'}</span>
            </button>
          </div>
        </div>
      )}

      {loadError && (
        <div className="crm-lead-notes-error" role="alert">
          <CircleAlert size={14} />
          <span>{loadError}</span>
        </div>
      )}

      {loading ? (
        <div className="crm-lead-notes-empty">Loading notes…</div>
      ) : totalCount === 0 ? (
        <div className="crm-lead-notes-empty">
          {readOnly
            ? 'No internal notes recorded for this lead.'
            : 'No internal notes yet. Add your first note above.'}
        </div>
      ) : (
        <div className="crm-lead-notes-list">
          {sortedNotes.map((note) => {
            const authorName =
              profiles.find((p) => p.id === note.author_id)?.full_name || 'Team Member';
            return (
              <article key={note.id} className="crm-lead-notes-item">
                <div className="crm-lead-notes-item-meta">
                  <strong className="crm-lead-notes-author">{authorName}</strong>
                  <span className="crm-lead-notes-time">
                    <Clock3 size={11} aria-hidden="true" />
                    {formatLeadNoteTimestamp(note.created_at)}
                  </span>
                </div>
                <p className="crm-lead-notes-content">{note.content}</p>
              </article>
            );
          })}

          {trimmedLegacy && (
            <article className="crm-lead-notes-item legacy">
              <div className="crm-lead-notes-item-meta">
                <span className="crm-lead-notes-legacy-badge">Earlier Note (Legacy)</span>
                <span className="crm-lead-notes-time">Preserved read-only</span>
              </div>
              <p className="crm-lead-notes-content">{trimmedLegacy}</p>
            </article>
          )}
        </div>
      )}
    </section>
  );
}
