import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CircleAlert,
  Code2,
  Copy,
  Edit2,
  Globe,
  PauseCircle,
  PlayCircle,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { SettingsSalesSpecialization } from '@/components/settings/MetaFormsSection';
import {
  WebsiteFormModal,
  WebsiteInstructionsModal,
} from '@/components/settings/WebsiteIntegrationModals';
import {
  formatWebsiteDate,
  WEBSITE_LEAD_INTAKE_ENDPOINT,
  type WebsiteIntegration,
} from '@/lib/websiteIntegrations';
import '@/styles/website-integrations.css';

type WebsiteIntegrationsSectionProps = {
  salesSpecializations: readonly { id: SettingsSalesSpecialization; label: string }[];
  specializationLabels: Record<SettingsSalesSpecialization, string>;
  poolCounts: Record<SettingsSalesSpecialization, number>;
};

export function WebsiteIntegrationsSection({
  salesSpecializations,
  specializationLabels,
  poolCounts,
}: WebsiteIntegrationsSectionProps) {
  const [websites, setWebsites] = useState<WebsiteIntegration[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingSite, setEditingSite] = useState<WebsiteIntegration | null>(null);
  const [instructionsSite, setInstructionsSite] = useState<WebsiteIntegration | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadWebsites = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const { data, error } = await supabase
        .from('website_integrations')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) throw error;
      setWebsites((data ?? []) as WebsiteIntegration[]);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to load website integrations. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWebsites();
  }, [loadWebsites]);

  const handleSaveWebsite = async (payload: {
    id?: string;
    name: string;
    allowed_origins: string[];
    default_specialization: SettingsSalesSpecialization;
    description: string;
    is_active: boolean;
  }) => {
    setSaving(true);
    setModalError('');
    setFeedback(null);
    try {
      const action = payload.id ? 'update' : 'create';
      const { data, error } = await supabase.functions.invoke('website-admin', {
        method: 'POST',
        body: { action, ...payload },
      });

      if (error || !data?.success) {
        const msg = data?.error || error?.message || 'Could not save website configuration.';
        setModalError(msg);
        return;
      }

      const savedSite = data.website as WebsiteIntegration;
      setShowFormModal(false);
      setEditingSite(null);
      setFeedback({
        type: 'success',
        message: payload.id
          ? `"${savedSite.name}" updated successfully.`
          : `"${savedSite.name}" registered with public site key ${savedSite.site_key}.`,
      });
      await loadWebsites();
      if (!payload.id && savedSite) {
        setInstructionsSite(savedSite);
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unexpected error saving website.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (site: WebsiteIntegration) => {
    setTogglingId(site.id);
    setFeedback(null);
    try {
      const nextActive = !site.is_active;
      const { data, error } = await supabase.functions.invoke('website-admin', {
        method: 'POST',
        body: {
          action: 'toggle_active',
          id: site.id,
          is_active: nextActive,
        },
      });

      if (error || !data?.success) {
        setFeedback({
          type: 'error',
          message: data?.error || error?.message || 'Failed to update website status.',
        });
        return;
      }

      setFeedback({
        type: 'success',
        message: nextActive
          ? `"${site.name}" activated and now accepting submissions.`
          : `"${site.name}" deactivated. Incoming submissions are now blocked.`,
      });
      await loadWebsites();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to update website status.',
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section className="crm-webint-card" aria-label="Website Integrations">
      <div className="crm-webint-head">
        <div className="crm-webint-head-copy">
          <div className="crm-webint-title-row">
            <span className="crm-webint-icon-badge" aria-hidden="true">
              <Globe size={17} />
            </span>
            <h2>Website Integrations</h2>
          </div>
          <p className="crm-webint-subtitle">
            Register landing pages, lock exact allowed origins, and route incoming enquiries
            automatically into sales specialization pools—no secret edits required.
          </p>
        </div>

        <button
          type="button"
          className="crm-webint-primary-btn"
          onClick={() => {
            setModalError('');
            setEditingSite(null);
            setShowFormModal(true);
          }}
        >
          <Plus size={15} />
          <span>Add Website</span>
        </button>
      </div>

      <div className="crm-webint-endpoint-strip">
        <div className="crm-webint-endpoint-meta">
          <span className="crm-webint-endpoint-label">Shared Permanent Intake Endpoint (POST)</span>
          <code className="crm-webint-code-inline">{WEBSITE_LEAD_INTAKE_ENDPOINT}</code>
        </div>
        <button
          type="button"
          className="crm-webint-secondary-btn"
          onClick={() => handleCopyText('endpoint', WEBSITE_LEAD_INTAKE_ENDPOINT)}
        >
          {copiedId === 'endpoint' ? <Check size={13} /> : <Copy size={13} />}
          <span>{copiedId === 'endpoint' ? 'Copied' : 'Copy Endpoint'}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`crm-webint-banner ${feedback.type}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          {feedback.type === 'error' ? (
            <CircleAlert size={16} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={16} aria-hidden="true" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {loading ? (
        <div className="crm-webint-state">
          <p>Loading registered websites…</p>
        </div>
      ) : loadError ? (
        <div className="crm-webint-state" role="alert">
          <CircleAlert size={18} aria-hidden="true" />
          <p>{loadError}</p>
          <button type="button" className="crm-webint-secondary-btn" onClick={loadWebsites}>
            <RotateCcw size={13} />
            <span>Retry</span>
          </button>
        </div>
      ) : websites.length === 0 ? (
        <div className="crm-webint-state">
          <Globe size={22} aria-hidden="true" />
          <p>
            No websites registered yet. Click <strong>Add Website</strong> to connect your first
            landing page.
          </p>
        </div>
      ) : (
        <div className="crm-webint-list">
          {websites.map((site) => {
            const isToggling = togglingId === site.id;
            const specLabel =
              specializationLabels[site.default_specialization] || site.default_specialization;

            return (
              <article
                key={site.id}
                className={`crm-webint-item ${site.is_active ? '' : 'inactive'}`}
              >
                <div className="crm-webint-item-top">
                  <div className="crm-webint-item-identity">
                    <div className="crm-webint-item-name-row">
                      <h3 className="crm-webint-item-name">{site.name}</h3>
                      <span className={`crm-webint-pill ${site.is_active ? 'active' : 'inactive'}`}>
                        {site.is_active ? 'Active' : 'Inactive'}
                      </span>
                      <span
                        className={`crm-webint-pill ${
                          site.default_specialization === 'performance_marketing'
                            ? 'spec-pm'
                            : 'spec-pb'
                        }`}
                      >
                        {specLabel}
                      </span>
                    </div>

                    <div className="crm-webint-domain-row">
                      <span>{site.primary_origin}</span>
                      {site.allowed_origins.length > 1 && (
                        <span className="crm-webint-hint">
                          +{site.allowed_origins.length - 1} more origin
                          {site.allowed_origins.length > 2 ? 's' : ''}
                        </span>
                      )}
                    </div>

                    {site.description && <p className="crm-webint-desc">{site.description}</p>}
                  </div>

                  <div className="crm-webint-item-actions">
                    <button
                      type="button"
                      className="crm-webint-secondary-btn"
                      onClick={() => setInstructionsSite(site)}
                    >
                      <Code2 size={13} />
                      <span>Instructions</span>
                    </button>
                    <button
                      type="button"
                      className="crm-webint-secondary-btn"
                      onClick={() => {
                        setModalError('');
                        setEditingSite(site);
                        setShowFormModal(true);
                      }}
                      disabled={isToggling}
                    >
                      <Edit2 size={13} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      className={`crm-webint-secondary-btn ${
                        site.is_active ? 'danger' : 'activate'
                      }`}
                      onClick={() => handleToggleActive(site)}
                      disabled={isToggling}
                    >
                      {site.is_active ? <PauseCircle size={13} /> : <PlayCircle size={13} />}
                      <span>
                        {isToggling
                          ? 'Updating…'
                          : site.is_active
                            ? 'Deactivate'
                            : 'Activate'}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="crm-webint-item-footer">
                  <div className="crm-webint-key-chip">
                    <span>Site key: {site.site_key}</span>
                    <button
                      type="button"
                      className="crm-webint-icon-btn"
                      aria-label={`Copy site key for ${site.name}`}
                      onClick={() => handleCopyText(site.id, site.site_key)}
                    >
                      {copiedId === site.id ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                  <span>Created {formatWebsiteDate(site.created_at)}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showFormModal && (
        <WebsiteFormModal
          editing={editingSite}
          salesSpecializations={salesSpecializations}
          poolCounts={poolCounts}
          saving={saving}
          error={modalError}
          onClose={() => {
            if (!saving) {
              setShowFormModal(false);
              setEditingSite(null);
            }
          }}
          onSubmit={handleSaveWebsite}
        />
      )}

      {instructionsSite && (
        <WebsiteInstructionsModal
          site={instructionsSite}
          specializationLabel={
            specializationLabels[instructionsSite.default_specialization] ||
            instructionsSite.default_specialization
          }
          onClose={() => setInstructionsSite(null)}
        />
      )}
    </section>
  );
}
