import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CircleAlert,
  Copy,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { SettingsSalesSpecialization } from '@/components/settings/MetaFormsSection';
import {
  buildClaudeIntegrationPrompt,
  parseWebsiteOriginsInput,
  validateWebsiteForm,
  WEBSITE_LEAD_INTAKE_ENDPOINT,
  type WebsiteIntegration,
} from '@/lib/websiteIntegrations';

type WebsiteFormModalProps = {
  editing: WebsiteIntegration | null;
  salesSpecializations: readonly { id: SettingsSalesSpecialization; label: string }[];
  poolCounts: Record<SettingsSalesSpecialization, number>;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (payload: {
    id?: string;
    name: string;
    allowed_origins: string[];
    default_specialization: SettingsSalesSpecialization;
    description: string;
    is_active: boolean;
  }) => Promise<void>;
};

export function WebsiteFormModal({
  editing,
  salesSpecializations,
  poolCounts,
  saving,
  error,
  onClose,
  onSubmit,
}: WebsiteFormModalProps) {
  const [name, setName] = useState(editing?.name ?? '');
  const [originsText, setOriginsText] = useState(
    editing ? editing.allowed_origins.join('\n') : '',
  );
  const [defaultSpecialization, setDefaultSpecialization] = useState<SettingsSalesSpecialization>(
    editing?.default_specialization ?? 'performance_marketing',
  );
  const [description, setDescription] = useState(editing?.description ?? '');
  const [isActive, setIsActive] = useState(editing ? editing.is_active : true);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  const parsedOrigins = useMemo(() => {
    if (!originsText.trim()) return null;
    return parseWebsiteOriginsInput(originsText);
  }, [originsText]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError('');
    const err = validateWebsiteForm({
      name,
      originsText,
      defaultSpecialization,
      description,
    });
    if (err) {
      setLocalError(err);
      return;
    }
    const originsRes = parseWebsiteOriginsInput(originsText);
    if (!originsRes.ok) {
      setLocalError(originsRes.error);
      return;
    }
    await onSubmit({
      id: editing?.id,
      name: name.trim(),
      allowed_origins: originsRes.origins,
      default_specialization: defaultSpecialization,
      description: description.trim(),
      is_active: isActive,
    });
  };

  const displayError = localError || error;

  return (
    <div
      className="crm-webint-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <section
        className="crm-webint-modal"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? 'Edit Website Integration' : 'Add Website Integration'}
      >
        <div className="crm-webint-modal-head">
          <div>
            <h3>{editing ? 'Edit Website' : 'Add Website'}</h3>
            <p>
              {editing
                ? 'Update allowed origins, specialization routing, or status. The public site key stays unchanged.'
                : 'Register a landing page to generate a public site key and enable automatic CRM routing.'}
            </p>
          </div>
          <button
            type="button"
            className="crm-webint-close-btn"
            aria-label="Close modal"
            onClick={onClose}
            disabled={saving}
          >
            <X size={18} />
          </button>
        </div>

        <form className="crm-webint-form" onSubmit={handleSubmit}>
          {displayError && (
            <div className="crm-webint-banner error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>{displayError}</span>
            </div>
          )}

          <label className="crm-webint-field">
            <span>Website name *</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. RAP Performance Marketing LP"
              maxLength={120}
              required
              disabled={saving}
            />
          </label>

          <label className="crm-webint-field">
            <span>Website URL / Allowed origin(s) *</span>
            <textarea
              rows={3}
              value={originsText}
              onChange={(e) => setOriginsText(e.target.value)}
              placeholder={'https://rap.tahamedia.in\nhttps://taha-rap.vercel.app'}
              required
              disabled={saving}
            />
            <p className="crm-webint-hint">
              Enter one exact origin per line (or comma-separated). Supports custom HTTPS domains,
              Vercel, Netlify, and http://localhost:&lt;port&gt;. Wildcards (*) are not permitted.
            </p>
            {parsedOrigins && parsedOrigins.ok && (
              <div className="crm-webint-origins-preview" aria-label="Normalized allowed origins">
                {parsedOrigins.origins.map((origin) => (
                  <span key={origin} className="crm-webint-origin-chip">
                    {origin}
                  </span>
                ))}
              </div>
            )}
          </label>

          <label className="crm-webint-field">
            <span>Default specialization (lead routing pool) *</span>
            <select
              value={defaultSpecialization}
              onChange={(e) =>
                setDefaultSpecialization(e.target.value as SettingsSalesSpecialization)
              }
              disabled={saving}
            >
              {salesSpecializations.map((spec) => (
                <option key={spec.id} value={spec.id}>
                  {spec.label} ({poolCounts[spec.id] ?? 0} active)
                </option>
              ))}
            </select>
            <p className="crm-webint-hint">
              Enforced server-side on every submission. Website requests cannot override this pool.
            </p>
            {(poolCounts[defaultSpecialization] ?? 0) === 0 && (
              <div className="crm-webint-security-note">
                <AlertTriangle size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  No active salespeople are currently assigned to this specialization pool. New leads
                  will enter unassigned until a salesperson is added.
                </span>
              </div>
            )}
          </label>

          <label className="crm-webint-field">
            <span>Description (optional)</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Campaign notes or landing page purpose…"
              maxLength={500}
              disabled={saving}
            />
          </label>

          <label className="crm-webint-checkbox">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              disabled={saving}
            />
            <span>Active (immediately accept submissions from allowed origins)</span>
          </label>

          <div className="crm-webint-modal-footer">
            <button
              type="button"
              className="crm-webint-secondary-btn"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="crm-webint-primary-btn" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Register Website'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

type WebsiteInstructionsModalProps = {
  site: WebsiteIntegration;
  specializationLabel: string;
  onClose: () => void;
};

export function WebsiteInstructionsModal({
  site,
  specializationLabel,
  onClose,
}: WebsiteInstructionsModalProps) {
  const [copiedField, setCopiedField] = useState<'endpoint' | 'key' | 'prompt' | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const claudePrompt = useMemo(
    () => buildClaudeIntegrationPrompt(site, specializationLabel),
    [site, specializationLabel],
  );

  const handleCopy = async (field: 'endpoint' | 'key' | 'prompt', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  return (
    <div
      className="crm-webint-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="crm-webint-modal wide"
        role="dialog"
        aria-modal="true"
        aria-label={`Integration instructions for ${site.name}`}
      >
        <div className="crm-webint-modal-head">
          <div>
            <h3>Integration Instructions · {site.name}</h3>
            <p>
              Share these public connection details or copy the Claude prompt to connect your
              landing page form.
            </p>
          </div>
          <button
            type="button"
            className="crm-webint-close-btn"
            aria-label="Close instructions"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="crm-webint-security-note" role="note">
          <ShieldAlert size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            <strong>Security Notice:</strong> Never expose Supabase service-role keys, anon keys, or
            database credentials in website frontend code. The public <code>site_key</code> below
            only identifies this website and is validated server-side against your exact allowed
            origins.
          </span>
        </div>

        <div className="crm-webint-inst-grid">
          <div className="crm-webint-inst-box full">
            <div className="crm-webint-inst-box-head">
              <span className="crm-webint-inst-box-label">Permanent API Endpoint (POST)</span>
              <button
                type="button"
                className="crm-webint-secondary-btn"
                onClick={() => handleCopy('endpoint', WEBSITE_LEAD_INTAKE_ENDPOINT)}
              >
                {copiedField === 'endpoint' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedField === 'endpoint' ? 'Copied' : 'Copy URL'}</span>
              </button>
            </div>
            <code className="crm-webint-code-inline">{WEBSITE_LEAD_INTAKE_ENDPOINT}</code>
          </div>

          <div className="crm-webint-inst-box">
            <div className="crm-webint-inst-box-head">
              <span className="crm-webint-inst-box-label">Public Site Key</span>
              <button
                type="button"
                className="crm-webint-secondary-btn"
                onClick={() => handleCopy('key', site.site_key)}
              >
                {copiedField === 'key' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedField === 'key' ? 'Copied' : 'Copy Key'}</span>
              </button>
            </div>
            <code className="crm-webint-code-inline">{site.site_key}</code>
          </div>

          <div className="crm-webint-inst-box">
            <span className="crm-webint-inst-box-label">Routing Pool &amp; Status</span>
            <div className="crm-webint-item-name-row">
              <span
                className={`crm-webint-pill ${
                  site.default_specialization === 'performance_marketing' ? 'spec-pm' : 'spec-pb'
                }`}
              >
                {specializationLabel}
              </span>
              <span className={`crm-webint-pill ${site.is_active ? 'active' : 'inactive'}`}>
                {site.is_active ? 'Active' : 'Inactive'}
              </span>
            </div>
          </div>

          <div className="crm-webint-inst-box full">
            <span className="crm-webint-inst-box-label">Allowed Origin(s)</span>
            <div className="crm-webint-origins-preview">
              {site.allowed_origins.map((origin) => (
                <span key={origin} className="crm-webint-origin-chip">
                  {origin}
                </span>
              ))}
            </div>
          </div>

          <div className="crm-webint-inst-box">
            <span className="crm-webint-inst-box-label">Required Headers &amp; Fields</span>
            <p className="crm-webint-hint">
              <strong>Headers:</strong> <code>Content-Type: application/json</code>,{' '}
              <code>Idempotency-Key: &lt;uuid&gt;</code>
              <br />
              <strong>Required JSON:</strong> <code>site_key</code>, <code>name</code>,{' '}
              <code>phone</code>
              <br />
              <strong>Optional JSON:</strong> <code>email</code>, <code>service</code>,{' '}
              <code>landing_page</code>, <code>campaign</code>, <code>utm_*</code>,{' '}
              <code>page_url</code>, <code>message</code>, <code>custom_fields</code>,{' '}
              <code>hp</code> (honeypot)
            </p>
          </div>

          <div className="crm-webint-inst-box">
            <span className="crm-webint-inst-box-label">Idempotency &amp; Responses</span>
            <p className="crm-webint-hint">
              Generate one UUID per submit attempt and reuse it on retries so duplicates are never
              created.
              <br />
              <strong>201:</strong> Created · <strong>200:</strong> Duplicate accepted ·{' '}
              <strong>400:</strong> Validation error · <strong>403:</strong> Origin/inactive ·{' '}
              <strong>413:</strong> &gt;16 KB · <strong>429:</strong> Rate limit
            </p>
          </div>

          <div className="crm-webint-inst-box full">
            <div className="crm-webint-inst-box-head">
              <span className="crm-webint-inst-box-label">
                <Sparkles size={12} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />
                Ready-to-Copy Prompt for Claude
              </span>
              <button
                type="button"
                className="crm-webint-primary-btn"
                onClick={() => handleCopy('prompt', claudePrompt)}
              >
                {copiedField === 'prompt' ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedField === 'prompt' ? 'Prompt Copied' : 'Copy Claude Prompt'}</span>
              </button>
            </div>
            <pre className="crm-webint-prompt-pre">{claudePrompt}</pre>
          </div>
        </div>

        <div className="crm-webint-modal-footer">
          <button type="button" className="crm-webint-secondary-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </section>
    </div>
  );
}
