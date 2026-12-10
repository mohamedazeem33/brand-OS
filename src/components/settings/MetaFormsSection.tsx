import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit2,
  FileText,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { parseMetaInstantFormUrl } from '@/lib/metaFormParser';

export type SettingsSalesSpecialization = 'performance_marketing' | 'personal_branding';

export type MetaLeadForm = {
  id: string;
  name: string;
  meta_form_name?: string;
  status?: string;
  specialization?: SettingsSalesSpecialization | null;
  connection_status?: 'saved' | 'connected' | 'receiving_leads';
  page_id?: string;
  verified_page_id?: string;
  verified_at?: string;
  verified_by?: string;
  verification_sig?: string;
};

type MetaFormsSectionProps = {
  forms: MetaLeadForm[];
  salesSpecializations: readonly { id: SettingsSalesSpecialization; label: string }[];
  specializationLabels: Record<SettingsSalesSpecialization, string>;
  poolCounts: Record<SettingsSalesSpecialization, number>;
  onFormsUpdated: (forms: MetaLeadForm[]) => void;
  onReloadSettings: () => Promise<void>;
};

export function MetaFormsSection({
  forms,
  salesSpecializations,
  specializationLabels,
  poolCounts,
  onFormsUpdated,
  onReloadSettings,
}: MetaFormsSectionProps) {
  const [instantFormLink, setInstantFormLink] = useState('');
  const [instantFormName, setInstantFormName] = useState('');
  const [instantFormSpecialization, setInstantFormSpecialization] = useState<
    SettingsSalesSpecialization | ''
  >('');
  const [verifyingForm, setVerifyingForm] = useState(false);
  const [formFeedback, setFormFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [editingFormId, setEditingFormId] = useState<string | null>(null);
  const [editingFormName, setEditingFormName] = useState('');
  const [formActionInProgress, setFormActionInProgress] = useState<string | null>(null);
  const [pendingRemoveForm, setPendingRemoveForm] = useState<MetaLeadForm | null>(null);

  const parsedFormLink = useMemo(() => {
    if (!instantFormLink.trim()) return null;
    return parseMetaInstantFormUrl(instantFormLink);
  }, [instantFormLink]);

  const isRemovingPending =
    pendingRemoveForm !== null && formActionInProgress === pendingRemoveForm.id;

  useEffect(() => {
    if (!pendingRemoveForm) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isRemovingPending) {
        setPendingRemoveForm(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [pendingRemoveForm, isRemovingPending]);

  // 1. verify_and_register_meta_form (Add Form)
  const handleAddForm = async (e: FormEvent) => {
    e.preventDefault();
    if (!instantFormLink.trim()) return;

    setVerifyingForm(true);
    setFormFeedback(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
        method: 'PATCH',
        body: {
          action: 'verify_and_register_meta_form',
          form_url: instantFormLink.trim(),
          custom_name: instantFormName.trim(),
          specialization: instantFormSpecialization || null,
        },
      });

      if (fnError || !data?.success) {
        const errorMsg = data?.error || fnError?.message || 'Verification failed.';
        setFormFeedback({
          type: 'error',
          message: errorMsg,
        });
        return;
      }

      setFormFeedback({
        type: 'success',
        message: data.message || 'Form verified with Meta and registered successfully.',
      });
      setInstantFormLink('');
      setInstantFormName('');
      setInstantFormSpecialization('');
      if (data.forms) {
        onFormsUpdated(data.forms);
      } else {
        await onReloadSettings();
      }
    } catch (err: any) {
      console.error('Error verifying form:', err);
      setFormFeedback({
        type: 'error',
        message: err.message || 'An unexpected error occurred during form verification.',
      });
    } finally {
      setVerifyingForm(false);
    }
  };

  // 2. set_meta_form_specialization
  const handleUpdateFormSpecialization = async (
    formItem: MetaLeadForm,
    nextSpecialization: SettingsSalesSpecialization | '',
  ) => {
    setFormActionInProgress(formItem.id);
    setFormFeedback(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
        method: 'PATCH',
        body: {
          action: 'set_meta_form_specialization',
          form_id: formItem.id,
          specialization: nextSpecialization || null,
        },
      });

      if (fnError || !data?.success) {
        setFormFeedback({
          type: 'error',
          message: data?.error || fnError?.message || 'Failed to update form specialization.',
        });
        return;
      }

      setFormFeedback({
        type: 'success',
        message: data.message || 'Form specialization updated successfully.',
      });
      if (data.forms) {
        onFormsUpdated(data.forms);
      } else {
        await onReloadSettings();
      }
    } catch (err: any) {
      setFormFeedback({
        type: 'error',
        message: err.message || 'Error updating form specialization.',
      });
    } finally {
      setFormActionInProgress(null);
    }
  };

  // 3. verify_and_register_meta_form (unsigned) & 4. set_meta_form_status
  const handleToggleFormStatus = async (formItem: MetaLeadForm) => {
    setFormActionInProgress(formItem.id);
    setFormFeedback(null);
    try {
      if (!formItem.verification_sig) {
        const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
          method: 'PATCH',
          body: {
            action: 'verify_and_register_meta_form',
            form_id: formItem.id,
            custom_name: formItem.name,
          },
        });

        if (fnError || !data?.success) {
          setFormFeedback({
            type: 'error',
            message: data?.error || fnError?.message || 'Failed to verify and sign form with Meta.',
          });
          return;
        }

        setFormFeedback({
          type: 'success',
          message: data.message || 'Form verified with Meta and sealed successfully.',
        });
        if (data.forms) {
          onFormsUpdated(data.forms);
        } else {
          await onReloadSettings();
        }
        return;
      }

      const nextStatus = formItem.status === 'active' ? 'inactive' : 'active';
      const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
        method: 'PATCH',
        body: {
          action: 'set_meta_form_status',
          form_id: formItem.id,
          status: nextStatus,
        },
      });

      if (fnError || !data?.success) {
        setFormFeedback({
          type: 'error',
          message: data?.error || fnError?.message || 'Failed to update form status.',
        });
        return;
      }

      setFormFeedback({
        type: 'success',
        message: data.message || `Form status updated to ${nextStatus}.`,
      });
      if (data.forms) {
        onFormsUpdated(data.forms);
      } else {
        await onReloadSettings();
      }
    } catch (err: any) {
      setFormFeedback({ type: 'error', message: err.message || 'Error updating form status.' });
    } finally {
      setFormActionInProgress(null);
    }
  };

  // 5. rename_meta_form
  const handleSaveRename = async (formId: string) => {
    if (!editingFormName.trim()) return;
    setFormActionInProgress(formId);
    setFormFeedback(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
        method: 'PATCH',
        body: {
          action: 'rename_meta_form',
          form_id: formId,
          new_name: editingFormName.trim(),
        },
      });

      if (fnError || !data?.success) {
        setFormFeedback({
          type: 'error',
          message: data?.error || fnError?.message || 'Failed to rename form.',
        });
        return;
      }

      setFormFeedback({
        type: 'success',
        message: data.message || 'Form renamed successfully.',
      });
      setEditingFormId(null);
      setEditingFormName('');
      if (data.forms) {
        onFormsUpdated(data.forms);
      } else {
        await onReloadSettings();
      }
    } catch (err: any) {
      setFormFeedback({ type: 'error', message: err.message || 'Error renaming form.' });
    } finally {
      setFormActionInProgress(null);
    }
  };

  // 6. remove_meta_form (invoked only after explicit confirmation modal)
  const handleConfirmRemoveForm = async () => {
    if (!pendingRemoveForm) return;
    const formItem = pendingRemoveForm;
    setFormActionInProgress(formItem.id);
    setFormFeedback(null);
    try {
      const { data, error: fnError } = await supabase.functions.invoke('team-admin', {
        method: 'PATCH',
        body: {
          action: 'remove_meta_form',
          form_id: formItem.id,
        },
      });

      if (fnError || !data?.success) {
        setFormFeedback({
          type: 'error',
          message: data?.error || fnError?.message || 'Failed to deactivate form.',
        });
        return;
      }

      setFormFeedback({
        type: 'success',
        message: data.message || 'Form deactivated and removed from active list.',
      });
      setPendingRemoveForm(null);
      if (data.forms) {
        onFormsUpdated(data.forms);
      } else {
        await onReloadSettings();
      }
    } catch (err: any) {
      setFormFeedback({ type: 'error', message: err.message || 'Error deactivating form.' });
    } finally {
      setFormActionInProgress(null);
    }
  };

  return (
    <div>
      {formFeedback && (
        <div
          className={`crm-settings-alert ${formFeedback.type === 'error' ? 'error' : 'success'}`}
          role={formFeedback.type === 'error' ? 'alert' : 'status'}
        >
          {formFeedback.type === 'error' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
          <span>{formFeedback.message}</span>
        </div>
      )}

      {/* Card 1: Register New Meta Instant Form */}
      <section className="crm-settings-card">
        <div className="crm-settings-section-head">
          <h2>Meta Instant Form Manager</h2>
          <p>
            Register, verify, and manage Facebook Instant Forms authorized to feed sales leads into Taha Media.
          </p>
        </div>

        <form onSubmit={handleAddForm} className="crm-settings-meta-add-form">
          <div className="crm-settings-meta-add-inputs">
            <div className="crm-settings-meta-add-row">
              <input
                type="text"
                className="crm-settings-meta-input"
                placeholder="Paste Meta Instant Form link or numeric Form ID"
                value={instantFormLink}
                onChange={(e) => setInstantFormLink(e.target.value)}
                disabled={verifyingForm}
              />
              <input
                type="text"
                className="crm-settings-meta-input"
                placeholder="Custom display name (e.g. Client Enquiry Form)"
                value={instantFormName}
                onChange={(e) => setInstantFormName(e.target.value)}
                disabled={verifyingForm}
              />
              <select
                className="crm-settings-meta-select"
                aria-label="Sales specialization pool"
                value={instantFormSpecialization}
                onChange={(e) =>
                  setInstantFormSpecialization(e.target.value as SettingsSalesSpecialization | '')
                }
                disabled={verifyingForm}
              >
                <option value="">Unassigned (Legacy rotation)</option>
                {salesSpecializations.map((spec) => (
                  <option key={spec.id} value={spec.id}>
                    {spec.label} ({poolCounts[spec.id]} active)
                  </option>
                ))}
              </select>
            </div>

            {instantFormSpecialization && poolCounts[instantFormSpecialization] === 0 && (
              <div className="crm-settings-pool-warning" role="alert">
                <AlertTriangle size={14} />
                <span>
                  No active <strong>{specializationLabels[instantFormSpecialization]}</strong> salespeople. Leads will arrive unassigned until a salesperson is assigned to this pool.
                </span>
              </div>
            )}

            {parsedFormLink && (
              <div>
                {parsedFormLink.isValid ? (
                  <span className="crm-settings-detect-pill valid">
                    <Check size={13} />
                    Detected Form ID: <code>{parsedFormLink.formId}</code>
                    {parsedFormLink.pageId && ` (Page: ${parsedFormLink.pageId})`}
                  </span>
                ) : (
                  <span className="crm-settings-detect-pill invalid">
                    <AlertTriangle size={13} />
                    {parsedFormLink.error}
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="submit"
            className="crm-settings-primary-btn"
            disabled={
              verifyingForm ||
              !instantFormLink.trim() ||
              (parsedFormLink !== null && !parsedFormLink.isValid)
            }
          >
            <Plus size={15} />
            <span>{verifyingForm ? 'Verifying with Meta…' : 'Add Form'}</span>
          </button>
        </form>
      </section>

      {/* Card 2: Approved Instant Forms List */}
      <section className="crm-settings-card">
        <div className="crm-settings-forms-head">
          <h3>Approved Instant Forms</h3>
          <p>
            Only active forms verified to belong to Taha Media Page <code>909333612260598</code> create CRM leads.
          </p>
        </div>

        {forms.length === 0 ? (
          <div className="crm-settings-forms-empty">
            No approved Instant Forms registered yet. Paste a Meta Form link above to register your first campaign form.
          </div>
        ) : (
          <div className="crm-settings-forms-list">
            {forms.map((formItem) => {
              const isEditing = editingFormId === formItem.id;
              const isSigned = !!(formItem.verification_sig && formItem.verification_sig.trim());
              const isActive = formItem.status === 'active' && isSigned;
              const isBusy = formActionInProgress === formItem.id;
              const formSpec =
                formItem.specialization && specializationLabels[formItem.specialization]
                  ? formItem.specialization
                  : null;
              const emptySpecPool = Boolean(formSpec && poolCounts[formSpec] === 0);

              return (
                <div key={formItem.id} className="crm-settings-form-row">
                  <div className="crm-settings-form-row-main">
                    <div className="crm-settings-form-info">
                      <div className="crm-settings-form-icon">
                        <FileText size={16} />
                      </div>
                      <div className="crm-settings-form-text">
                        {isEditing ? (
                          <div className="crm-settings-rename-row">
                            <input
                              type="text"
                              className="crm-settings-rename-input"
                              value={editingFormName}
                              onChange={(e) => setEditingFormName(e.target.value)}
                              autoFocus
                            />
                            <button
                              type="button"
                              className="crm-settings-row-btn primary"
                              disabled={isBusy || !editingFormName.trim()}
                              onClick={() => handleSaveRename(formItem.id)}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className="crm-settings-row-btn"
                              disabled={isBusy}
                              onClick={() => setEditingFormId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="crm-settings-form-name-row">
                              <span className="crm-settings-form-name">{formItem.name}</span>
                              {formItem.meta_form_name && formItem.meta_form_name !== formItem.name && (
                                <span className="crm-settings-form-meta-name">
                                  ({formItem.meta_form_name})
                                </span>
                              )}
                              <span className={`crm-settings-pill ${formSpec ? 'pool' : 'legacy'}`}>
                                {formSpec ? specializationLabels[formSpec] : 'Unassigned (Legacy)'}
                              </span>
                            </div>
                            <div className="crm-settings-form-id-meta">
                              <span>
                                Form ID: <code>{formItem.id}</code>
                              </span>
                              <span>·</span>
                              <span>
                                Page:{' '}
                                <code>
                                  {formItem.verified_page_id || formItem.page_id || '909333612260598'}
                                </code>
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="crm-settings-form-actions">
                      <select
                        className="crm-settings-row-select"
                        aria-label={`Specialization for ${formItem.name}`}
                        value={formSpec ?? ''}
                        disabled={isBusy || !isSigned}
                        title={
                          !isSigned
                            ? 'Verify this form with Meta before assigning a specialization pool'
                            : 'Assign sales specialization pool'
                        }
                        onChange={(e) =>
                          handleUpdateFormSpecialization(
                            formItem,
                            e.target.value as SettingsSalesSpecialization | '',
                          )
                        }
                      >
                        <option value="">Unassigned (Legacy rotation)</option>
                        {salesSpecializations.map((spec) => (
                          <option key={spec.id} value={spec.id}>
                            {spec.label} ({poolCounts[spec.id]} active)
                          </option>
                        ))}
                      </select>

                      {!isSigned ? (
                        <span
                          className="crm-settings-pill unverified"
                          title="Missing cryptographic verification signature. Must be verified with Meta to activate."
                        >
                          Unverified
                        </span>
                      ) : (
                        <span className={`crm-settings-pill ${isActive ? 'active' : 'inactive'}`}>
                          {isActive ? 'Active' : 'Inactive'}
                        </span>
                      )}

                      <button
                        type="button"
                        className="crm-settings-row-btn"
                        disabled={isBusy}
                        onClick={() => handleToggleFormStatus(formItem)}
                        title={
                          !isSigned
                            ? 'Verify and sign form with Meta'
                            : isActive
                            ? 'Deactivate form'
                            : 'Activate form'
                        }
                      >
                        {!isSigned ? 'Verify' : isActive ? 'Deactivate' : 'Activate'}
                      </button>

                      {!isEditing && (
                        <button
                          type="button"
                          className="crm-settings-icon-btn"
                          title="Rename form"
                          aria-label={`Rename ${formItem.name}`}
                          disabled={isBusy}
                          onClick={() => {
                            setEditingFormId(formItem.id);
                            setEditingFormName(formItem.name);
                          }}
                        >
                          <Edit2 size={14} />
                        </button>
                      )}

                      <button
                        type="button"
                        className="crm-settings-icon-btn danger"
                        title="Remove form from active list"
                        aria-label={`Remove ${formItem.name}`}
                        disabled={isBusy}
                        onClick={() => setPendingRemoveForm(formItem)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {emptySpecPool && formSpec && (
                    <div className="crm-settings-pool-warning" role="alert">
                      <AlertTriangle size={14} />
                      <span>
                        No active <strong>{specializationLabels[formSpec]}</strong> salespeople. Leads from this form will be saved as <strong>Unassigned</strong> (never routed to another pool).
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="crm-settings-security-card">
          <div className="crm-settings-security-icon">
            <ShieldCheck size={19} />
          </div>
          <div>
            <h4>Cryptographic Whitelist Protection</h4>
            <p>
              Every approved form is verified with Meta Graph API v26.0 and sealed with a backend cryptographic signature. Submissions from unapproved, deactivated, or foreign-page forms are automatically discarded to prevent recruitment or irrelevant forms from entering your sales pipeline.
            </p>
          </div>
        </div>
      </section>

      {/* Centred Remove Meta Form Confirmation Modal */}
      {pendingRemoveForm && (
        <div
          className="crm-settings-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isRemovingPending) {
              setPendingRemoveForm(null);
            }
          }}
        >
          <section
            className="crm-settings-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Remove Meta Instant Form"
          >
            <div className="crm-settings-modal-icon">
              <AlertTriangle size={22} />
            </div>
            <h3>Remove Meta Instant Form?</h3>
            <p>
              Deactivate and remove this form from the active forms list? Future submissions from this form will no longer create CRM leads. Historical leads will remain intact.
            </p>
            <div className="crm-settings-modal-meta">
              <div>
                <strong>Form name:</strong> {pendingRemoveForm.name}
              </div>
              <div>
                <strong>Form ID:</strong> <code>{pendingRemoveForm.id}</code>
              </div>
            </div>
            <div className="crm-settings-modal-footer">
              <button
                type="button"
                className="crm-settings-secondary-btn"
                onClick={() => setPendingRemoveForm(null)}
                disabled={isRemovingPending}
              >
                Cancel
              </button>
              <button
                type="button"
                className="crm-settings-danger-btn"
                onClick={handleConfirmRemoveForm}
                disabled={isRemovingPending}
              >
                {isRemovingPending ? 'Removing…' : 'Remove form'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
