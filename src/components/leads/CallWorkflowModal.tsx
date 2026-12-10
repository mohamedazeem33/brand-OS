import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  CircleAlert,
  Clock,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';

export type CallWorkflowLead = {
  id: string;
  name: string;
  phone: string;
  notes: string;
  status: 'new' | 'contacted' | 'follow_up' | 'converted' | 'lost' | 'unqualified';
  follow_up_date?: string | null;
  next_follow_up_at?: string | null;
  qualification_status?: 'qualified' | 'unqualified' | null;
  unqualified_reason?: string | null;
  unqualified_notes?: string | null;
  unqualified_at?: string | null;
  unqualified_by?: string | null;
};

export type CallWorkflowProfile = {
  id: string;
  full_name: string;
  role: string;
};

export type CallWorkflowLogPayload = {
  interaction_type: 'outgoing' | 'incoming';
  attempt_number: number | null;
  call_result: 'attended' | 'not_attended';
  call_outcome: 'attended' | 'signal_problem' | 'full_ring';
  qualification_result: 'qualified' | 'unqualified' | null;
  response: string | null;
  unqualified_reason: string | null;
  unqualified_notes: string | null;
  scheduled_follow_up_at: string | null;
  follow_up_status: 'pending' | 'completed' | 'cancelled' | 'superseded' | null;
  notes: string;
};

export type CallWorkflowExistingLog = {
  interaction_type: 'outgoing' | 'incoming';
};

type CallWorkflowModalProps = {
  lead: CallWorkflowLead;
  profile: CallWorkflowProfile;
  mode: 'outgoing' | 'incoming';
  existingLogs: CallWorkflowExistingLog[];
  unqualifiedReasonOptions: readonly string[];
  getLocalTodayDate: () => string;
  formatFollowUpTime: (isoString: string | null, dateOnly?: string | null) => string;
  friendlyError: () => string;
  onClose: () => void;
  onSave: (
    logPayload: CallWorkflowLogPayload,
    leadUpdates: Partial<CallWorkflowLead>,
  ) => Promise<void>;
};

export function computeAutoRetrySchedule(attemptNumber: number, now: Date = new Date()) {
  if (attemptNumber === 1) {
    // First attempt: 3 hours later on same day
    const scheduledDate = new Date(now.getTime() + 3 * 60 * 60 * 1000);
    const timeStr = scheduledDate.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    return {
      scheduledDate,
      label: `First Outgoing Attempt — Automatic retry in 3 hours (Today at ${timeStr})`,
    };
  }

  // Second attempt and beyond: Tomorrow at same time (+24 hours)
  const scheduledDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const dateStr = scheduledDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const timeStr = scheduledDate.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return {
    scheduledDate,
    label: `Outgoing Attempt #${attemptNumber} — Automatic retry tomorrow (${dateStr} at ${timeStr})`,
  };
}

export function CallWorkflowModal({
  lead,
  profile,
  mode,
  existingLogs,
  unqualifiedReasonOptions,
  getLocalTodayDate,
  formatFollowUpTime,
  friendlyError,
  onClose,
  onSave,
}: CallWorkflowModalProps) {
  // Outgoing attempt calculation (incoming callbacks DO NOT increment outgoing attempt number)
  const outgoingAttemptsCount = useMemo(
    () => existingLogs.filter((l) => l.interaction_type === 'outgoing').length,
    [existingLogs],
  );

  const attemptNumber = mode === 'outgoing' ? outgoingAttemptsCount + 1 : null;

  // Step state:
  // For outgoing: Step 1 (Did lead answer?), Step 2 (Unattended reason OR Qualification)
  // For incoming: advances directly to Qualification (since incoming was attended)
  const [attended, setAttended] = useState<boolean | null>(mode === 'incoming' ? true : null);
  const [notAttendedOutcome, setNotAttendedOutcome] = useState<'signal_problem' | 'full_ring' | null>(null);
  const [qualification, setQualification] = useState<'qualified' | 'unqualified' | null>(null);

  // Form inputs
  const [responseNotes, setResponseNotes] = useState('');
  const [unqualifiedReason, setUnqualifiedReason] = useState(unqualifiedReasonOptions[0]);
  const [unqualifiedExplanation, setUnqualifiedExplanation] = useState('');
  const [callNotes, setCallNotes] = useState('');

  // Follow-up scheduling
  const [followUpDate, setFollowUpDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1); // default tomorrow
    return d.toLocaleDateString('en-CA');
  });
  const [followUpTime, setFollowUpTime] = useState('11:00');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Escape-to-close (never closes while saving)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  // Automatic follow-up calculation for unattended calls
  const autoSchedule = useMemo(() => {
    if (attended !== false || !notAttendedOutcome || attemptNumber === null) return null;
    return computeAutoRetrySchedule(attemptNumber);
  }, [attended, notAttendedOutcome, attemptNumber]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');

    try {
      if (attended === false && notAttendedOutcome && autoSchedule) {
        // CASE: Not Attended (Signal Problem or Full Ring)
        const scheduledIso = autoSchedule.scheduledDate.toISOString();
        const scheduledDatePart = autoSchedule.scheduledDate.toLocaleDateString('en-CA');

        const logPayload: CallWorkflowLogPayload = {
          interaction_type: 'outgoing',
          attempt_number: attemptNumber,
          call_result: 'not_attended',
          call_outcome: notAttendedOutcome,
          qualification_result: null,
          response: null,
          unqualified_reason: null,
          unqualified_notes: null,
          scheduled_follow_up_at: scheduledIso,
          follow_up_status: 'pending',
          notes: callNotes.trim() || (notAttendedOutcome === 'signal_problem' ? 'Signal Problem' : 'Full Ring'),
        };

        const leadUpdates: Partial<CallWorkflowLead> = {
          status: 'follow_up',
          next_follow_up_at: scheduledIso,
          follow_up_date: scheduledDatePart,
        };

        await onSave(logPayload, leadUpdates);
      } else if (attended === true && qualification === 'qualified') {
        // CASE: Attended & Qualified
        if (!responseNotes.trim()) {
          setError('Please record the lead’s response or interest.');
          setSaving(false);
          return;
        }

        const scheduledAt = new Date(`${followUpDate}T${followUpTime}:00`);
        const scheduledIso = scheduledAt.toISOString();

        const logPayload: CallWorkflowLogPayload = {
          interaction_type: mode,
          attempt_number: attemptNumber,
          call_result: 'attended',
          call_outcome: 'attended',
          qualification_result: 'qualified',
          response: responseNotes.trim(),
          unqualified_reason: null,
          unqualified_notes: null,
          scheduled_follow_up_at: scheduledIso,
          follow_up_status: 'pending',
          notes: responseNotes.trim(),
        };

        const leadUpdates: Partial<CallWorkflowLead> = {
          status: 'follow_up',
          qualification_status: 'qualified',
          next_follow_up_at: scheduledIso,
          follow_up_date: followUpDate,
        };

        await onSave(logPayload, leadUpdates);
      } else if (attended === true && qualification === 'unqualified') {
        // CASE: Attended & Unqualified
        const logPayload: CallWorkflowLogPayload = {
          interaction_type: mode,
          attempt_number: attemptNumber,
          call_result: 'attended',
          call_outcome: 'attended',
          qualification_result: 'unqualified',
          response: null,
          unqualified_reason: unqualifiedReason,
          unqualified_notes: unqualifiedExplanation.trim() || null,
          scheduled_follow_up_at: null,
          follow_up_status: null,
          notes: `Unqualified: ${unqualifiedReason}${unqualifiedExplanation ? ` — ${unqualifiedExplanation.trim()}` : ''}`,
        };

        const leadUpdates: Partial<CallWorkflowLead> = {
          status: 'unqualified',
          qualification_status: 'unqualified',
          unqualified_reason: unqualifiedReason,
          unqualified_notes: unqualifiedExplanation.trim() || null,
          unqualified_at: new Date().toISOString(),
          unqualified_by: profile.id,
          next_follow_up_at: null,
          follow_up_date: null,
        };

        await onSave(logPayload, leadUpdates);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : friendlyError());
      setSaving(false);
    }
  };

  return (
    <div
      className="crm-call-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <section
        className={`crm-call-modal mode-${mode}`}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'outgoing' ? 'Record Outgoing Call' : 'Record Incoming Callback'}
      >
        <header className="crm-call-modal-header">
          <div className="crm-call-modal-header-copy">
            <span className={`crm-call-modal-badge ${mode}`}>
              {mode === 'outgoing' ? `Outgoing Attempt #${attemptNumber}` : 'Incoming Callback'}
            </span>
            <h2 className="crm-call-modal-title">
              {mode === 'outgoing' ? 'Record Outgoing Call' : 'Record Incoming Callback'}
            </h2>
            <p className="crm-call-modal-lead-meta">
              <strong>{lead.name}</strong>
              <span aria-hidden="true">·</span>
              <span>{lead.phone}</span>
            </p>
          </div>
          <button
            type="button"
            className="crm-call-modal-close"
            aria-label="Close call modal"
            onClick={onClose}
            disabled={saving}
          >
            <X size={19} />
          </button>
        </header>

        {mode === 'incoming' && (
          <div className="crm-call-modal-banner info">
            <PhoneIncoming size={18} aria-hidden="true" />
            <div>
              <strong>Customer Called You Back</strong>
              <span>
                This callback does not increment the outgoing attempt counter. Any previous pending automatic retries will be marked as superseded.
              </span>
            </div>
          </div>
        )}

        <form className="crm-call-modal-form" onSubmit={handleSubmit}>
          {/* STEP 1: Did the lead answer? (Outgoing only) */}
          {mode === 'outgoing' && (
            <div className="crm-call-modal-section">
              <p className="crm-call-modal-step-label">Step 1 / Call Answered?</p>
              <div className="crm-call-modal-choice-grid">
                <button
                  type="button"
                  className={`crm-call-modal-choice tone-green ${attended === true ? 'selected' : ''}`}
                  onClick={() => {
                    setAttended(true);
                    setNotAttendedOutcome(null);
                  }}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <UserCheck size={20} />
                  </span>
                  <span className="crm-call-modal-choice-title">Call Attended</span>
                  <span className="crm-call-modal-choice-desc">Lead picked up and spoke with you</span>
                </button>

                <button
                  type="button"
                  className={`crm-call-modal-choice tone-amber ${attended === false ? 'selected' : ''}`}
                  onClick={() => {
                    setAttended(false);
                    setQualification(null);
                  }}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <PhoneMissed size={20} />
                  </span>
                  <span className="crm-call-modal-choice-title">Call Not Attended</span>
                  <span className="crm-call-modal-choice-desc">
                    Lead did not answer, rang out, or signal issue
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 2A: If Not Attended */}
          {attended === false && (
            <div className="crm-call-modal-section">
              <p className="crm-call-modal-step-label">Step 2 / Select Unattended Outcome</p>
              <div className="crm-call-modal-choice-grid">
                <button
                  type="button"
                  className={`crm-call-modal-choice tone-amber ${notAttendedOutcome === 'signal_problem' ? 'selected' : ''}`}
                  onClick={() => setNotAttendedOutcome('signal_problem')}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <WifiOff size={19} />
                  </span>
                  <span className="crm-call-modal-choice-title">Signal Problem</span>
                  <span className="crm-call-modal-choice-desc">
                    Line busy, switched off, or network unreachable
                  </span>
                </button>

                <button
                  type="button"
                  className={`crm-call-modal-choice tone-amber ${notAttendedOutcome === 'full_ring' ? 'selected' : ''}`}
                  onClick={() => setNotAttendedOutcome('full_ring')}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <PhoneCall size={19} />
                  </span>
                  <span className="crm-call-modal-choice-title">Full Ring</span>
                  <span className="crm-call-modal-choice-desc">
                    Phone rang completely with no answer
                  </span>
                </button>
              </div>

              {autoSchedule && (
                <div className="crm-call-modal-banner success">
                  <Clock size={18} aria-hidden="true" />
                  <div>
                    <strong>Automatic Follow-up Rule Applied</strong>
                    <span>{autoSchedule.label}</span>
                  </div>
                </div>
              )}

              <label className="crm-call-modal-field">
                <span>Call notes (optional)</span>
                <input
                  type="text"
                  value={callNotes}
                  onChange={(e) => setCallNotes(e.target.value)}
                  placeholder="e.g. Tried twice, line was busy"
                />
              </label>
            </div>
          )}

          {/* STEP 2B: If Attended (or Incoming Callback) */}
          {attended === true && (
            <div className="crm-call-modal-section">
              <p className="crm-call-modal-step-label">
                {mode === 'outgoing' ? 'Step 2 / Lead Qualification' : 'Qualification'}
              </p>
              <div className="crm-call-modal-choice-grid">
                <button
                  type="button"
                  className={`crm-call-modal-choice tone-green ${qualification === 'qualified' ? 'selected' : ''}`}
                  onClick={() => setQualification('qualified')}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <CheckCircle2 size={20} />
                  </span>
                  <span className="crm-call-modal-choice-title">Qualified</span>
                  <span className="crm-call-modal-choice-desc">
                    Interested and meets criteria. Schedule follow-up.
                  </span>
                </button>

                <button
                  type="button"
                  className={`crm-call-modal-choice tone-red ${qualification === 'unqualified' ? 'selected' : ''}`}
                  onClick={() => setQualification('unqualified')}
                >
                  <span className="crm-call-modal-choice-icon" aria-hidden="true">
                    <Ban size={20} />
                  </span>
                  <span className="crm-call-modal-choice-title">Unqualified</span>
                  <span className="crm-call-modal-choice-desc">
                    Not interested, unfit, or wrong number.
                  </span>
                </button>
              </div>

              {/* If Qualified: Response + Date & Time */}
              {qualification === 'qualified' && (
                <div className="crm-call-modal-subpanel">
                  <label className="crm-call-modal-field">
                    <span>Lead response &amp; discussion notes *</span>
                    <textarea
                      rows={3}
                      value={responseNotes}
                      onChange={(e) => setResponseNotes(e.target.value)}
                      placeholder="e.g. Discussed 3-month Instagram Reels package. Client requested callback to review proposal."
                      required
                    />
                  </label>

                  <p className="crm-call-modal-step-label">Schedule Next Follow-up</p>
                  <div className="crm-call-modal-datetime-grid">
                    <label className="crm-call-modal-field">
                      <span>Follow-up Date</span>
                      <input
                        type="date"
                        min={getLocalTodayDate()}
                        value={followUpDate}
                        onChange={(e) => setFollowUpDate(e.target.value)}
                        required
                      />
                    </label>
                    <label className="crm-call-modal-field">
                      <span>Follow-up Time</span>
                      <input
                        type="time"
                        value={followUpTime}
                        onChange={(e) => setFollowUpTime(e.target.value)}
                        required
                      />
                    </label>
                  </div>
                </div>
              )}

              {/* If Unqualified: Reason selection + explanation */}
              {qualification === 'unqualified' && (
                <div className="crm-call-modal-subpanel">
                  <div className="crm-call-modal-banner danger">
                    <AlertTriangle size={18} aria-hidden="true" />
                    <div>
                      <strong>Lead will be removed from active pipeline</strong>
                      <span>
                        The lead will be archived permanently under Unqualified Leads for Admin review.
                      </span>
                    </div>
                  </div>

                  <label className="crm-call-modal-field">
                    <span>Unqualified reason *</span>
                    <select
                      value={unqualifiedReason}
                      onChange={(e) => setUnqualifiedReason(e.target.value)}
                    >
                      {unqualifiedReasonOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="crm-call-modal-field">
                    <span>Additional notes / explanation</span>
                    <textarea
                      rows={3}
                      value={unqualifiedExplanation}
                      onChange={(e) => setUnqualifiedExplanation(e.target.value)}
                      placeholder="Add details on why this lead is unqualified…"
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="crm-call-modal-error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="crm-call-modal-footer">
            <button
              type="button"
              className="crm-call-modal-btn-cancel"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>

            {attended === false && notAttendedOutcome && (
              <button type="submit" className="crm-call-modal-btn-primary" disabled={saving}>
                {saving ? (
                  'Saving…'
                ) : (
                  <>
                    Save Call &amp; Schedule Retry <ArrowRight size={16} />
                  </>
                )}
              </button>
            )}

            {attended === true && qualification === 'qualified' && (
              <button type="submit" className="crm-call-modal-btn-primary" disabled={saving}>
                {saving ? (
                  'Scheduling…'
                ) : (
                  <>
                    Save &amp; Schedule Follow-up <ArrowRight size={16} />
                  </>
                )}
              </button>
            )}

            {attended === true && qualification === 'unqualified' && (
              <button type="submit" className="crm-call-modal-btn-danger" disabled={saving}>
                {saving ? (
                  'Marking…'
                ) : (
                  <>
                    Mark Unqualified <Ban size={16} />
                  </>
                )}
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
