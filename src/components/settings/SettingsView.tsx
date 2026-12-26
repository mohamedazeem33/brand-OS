import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Globe,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  MetaFormsSection,
  type MetaLeadForm,
  type SettingsSalesSpecialization,
} from '@/components/settings/MetaFormsSection';
import { WebsiteIntegrationsSection } from '@/components/settings/WebsiteIntegrationsSection';
import '@/styles/settings.css';

export type AgencySettings = {
  id: number;
  agency_name: string;
  tagline: string;
  contact_email: string;
  contact_phone: string;
  address: string;
  logo_url: string | null;
  meta_connected: boolean;
  meta_page_name: string | null;
  meta_lead_forms: MetaLeadForm[];
  updated_at?: string;
  updated_by?: string | null;
};

type SettingsSection = 'profile' | 'integrations' | 'websites';

export type SettingsProfile = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  specialization?: SettingsSalesSpecialization | 'both' | null;
};

export function SettingsView({
  profile,
  profiles: initialProfiles = [],
  salesSpecializations,
  specializationLabels,
  onDirtyChange,
  onAgencyBrandingChange,
}: {
  profile: SettingsProfile;
  profiles?: SettingsProfile[];
  salesSpecializations: readonly { id: SettingsSalesSpecialization; label: string }[];
  specializationLabels: Record<SettingsSalesSpecialization, string>;
  onDirtyChange?: (dirty: boolean) => void;
  onAgencyBrandingChange?: (branding: { agency_name: string; logo_url: string | null }) => void;
}) {
  const [activeSection, setActiveSection] = useState<SettingsSection>('profile');
  const [settings, setSettings] = useState<AgencySettings | null>(null);
  const [form, setForm] = useState<{
    agency_name: string;
    tagline: string;
    contact_email: string;
    contact_phone: string;
    address: string;
  }>({
    agency_name: 'Taha Media',
    tagline: 'Performance & Growth Marketing',
    contact_email: 'contact@taha.in',
    contact_phone: '+91 98765 43210',
    address: 'Mumbai, Maharashtra, India',
  });

  // Logo state
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [stagedLogoFile, setStagedLogoFile] = useState<File | null>(null);
  const [stagedLogoPreview, setStagedLogoPreview] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Active sales profiles for specialization pool counts
  const [activeSalesProfiles, setActiveSalesProfiles] = useState<SettingsProfile[]>(() =>
    initialProfiles.filter((p) => p.role === 'sales' && p.is_active),
  );

  // General state
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [error, setError] = useState('');
  const [showCancelModal, setShowCancelModal] = useState(false);

  const loadSettings = async () => {
    setLoading(true);
    setError('');
    try {
      const [settingsRes, salesRes] = await Promise.all([
        supabase
          .from('agency_settings')
          .select('*')
          .order('id', { ascending: true })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('profiles')
          .select('id, email, full_name, role, is_active, specialization')
          .eq('role', 'sales')
          .eq('is_active', true),
      ]);

      if (settingsRes.error) throw settingsRes.error;
      const data = settingsRes.data;

      if (!salesRes.error && salesRes.data) {
        setActiveSalesProfiles(salesRes.data as SettingsProfile[]);
      }

      if (data) {
        setSettings(data);
        setForm({
          agency_name: data.agency_name || '',
          tagline: data.tagline || '',
          contact_email: data.contact_email || '',
          contact_phone: data.contact_phone || '',
          address: data.address || '',
        });
        setLogoUrl(data.logo_url || null);
      }
    } catch (err: any) {
      console.error('Error loading agency settings:', err);
      setError('Unable to load agency settings. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const isProfileDirty = useMemo(() => {
    if (!settings) return false;
    return (
      form.agency_name !== settings.agency_name ||
      form.tagline !== settings.tagline ||
      form.contact_email !== settings.contact_email ||
      form.contact_phone !== settings.contact_phone ||
      form.address !== settings.address ||
      stagedLogoFile !== null ||
      removeLogo !== false
    );
  }, [form, settings, stagedLogoFile, removeLogo]);

  useEffect(() => {
    onDirtyChange?.(isProfileDirty);
  }, [isProfileDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      if (stagedLogoPreview) {
        URL.revokeObjectURL(stagedLogoPreview);
      }
    };
  }, [stagedLogoPreview]);

  useEffect(() => {
    if (!showCancelModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        setShowCancelModal(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showCancelModal, saving]);

  const handleLogoFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    e.target.value = '';

    const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
    const allowedExts = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];
    const fileName = file.name.toLowerCase();
    const hasValidExt = allowedExts.some((ext) => fileName.endsWith(ext));

    if (!allowedTypes.includes(file.type) && !hasValidExt) {
      setError('Invalid file type. Supported formats are PNG, JPG, JPEG, SVG, and WebP.');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setError('File size exceeds 5MB limit. Please choose an image smaller than 5MB.');
      return;
    }

    if (stagedLogoPreview) {
      URL.revokeObjectURL(stagedLogoPreview);
    }

    const previewUrl = URL.createObjectURL(file);
    setStagedLogoFile(file);
    setStagedLogoPreview(previewUrl);
    setRemoveLogo(false);
    setError('');
  };

  const handleRevertLogo = () => {
    if (stagedLogoPreview) {
      URL.revokeObjectURL(stagedLogoPreview);
    }
    setStagedLogoFile(null);
    setStagedLogoPreview(null);
    setRemoveLogo(false);
  };

  const handleRemoveLogo = () => {
    if (stagedLogoPreview) {
      URL.revokeObjectURL(stagedLogoPreview);
    }
    setStagedLogoFile(null);
    setStagedLogoPreview(null);
    setRemoveLogo(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;

    setSaving(true);
    setError('');
    setSaveSuccess(false);

    try {
      let finalLogoUrl = settings.logo_url;

      if (removeLogo) {
        finalLogoUrl = null;
      } else if (stagedLogoFile) {
        const fileExt = stagedLogoFile.name.split('.').pop()?.toLowerCase() || 'png';
        const cleanExt = fileExt === 'jpeg' ? 'jpg' : fileExt;
        const fileName = `agency-logo-${Date.now()}.${cleanExt}`;
        const filePath = `branding/${fileName}`;

        const { error: uploadError } = await supabase.storage
          .from('agency-assets')
          .upload(filePath, stagedLogoFile, {
            cacheControl: '3600',
            upsert: true,
            contentType: stagedLogoFile.type,
          });

        if (uploadError) {
          throw new Error(`Logo upload failed: ${uploadError.message}`);
        }

        const { data: publicUrlData } = supabase.storage
          .from('agency-assets')
          .getPublicUrl(filePath);

        finalLogoUrl = publicUrlData.publicUrl;
      }

      const { data: updatedData, error: updateError } = await supabase
        .from('agency_settings')
        .update({
          agency_name: form.agency_name.trim(),
          tagline: form.tagline.trim(),
          contact_email: form.contact_email.trim(),
          contact_phone: form.contact_phone.trim(),
          address: form.address.trim(),
          logo_url: finalLogoUrl,
          updated_at: new Date().toISOString(),
          updated_by: profile.id,
        })
        .eq('id', settings.id)
        .select()
        .single();

      if (updateError) throw updateError;

      setSettings(updatedData);
      setLogoUrl(finalLogoUrl);
      setStagedLogoFile(null);
      setStagedLogoPreview(null);
      setRemoveLogo(false);
      setSaveSuccess(true);

      onAgencyBrandingChange?.({
        agency_name: form.agency_name.trim(),
        logo_url: finalLogoUrl,
      });

      setTimeout(() => setSaveSuccess(false), 4000);
    } catch (err: any) {
      console.error('Error saving agency profile:', err);
      setError(err?.message || 'Failed to save agency profile. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const confirmCancel = () => {
    if (settings) {
      setForm({
        agency_name: settings.agency_name || '',
        tagline: settings.tagline || '',
        contact_email: settings.contact_email || '',
        contact_phone: settings.contact_phone || '',
        address: settings.address || '',
      });
      setLogoUrl(settings.logo_url);
      if (stagedLogoPreview) {
        URL.revokeObjectURL(stagedLogoPreview);
      }
      setStagedLogoFile(null);
      setStagedLogoPreview(null);
      setRemoveLogo(false);
    }
    setShowCancelModal(false);
  };

  const poolCounts = useMemo<Record<SettingsSalesSpecialization, number>>(
    () => ({
      performance_marketing: activeSalesProfiles.filter(
        (p) =>
          p.specialization === 'performance_marketing' || p.specialization === 'both',
      ).length,
      personal_branding: activeSalesProfiles.filter(
        (p) => p.specialization === 'personal_branding' || p.specialization === 'both',
      ).length,
    }),
    [activeSalesProfiles],
  );

  const displayLogoSrc =
    stagedLogoPreview || (!removeLogo && logoUrl ? logoUrl : '/taha_logo.png');
  const isCustomLogo = !!stagedLogoPreview || (!removeLogo && !!logoUrl);

  return (
    <div className="crm-settings">
      <div className="crm-settings-inner">
        <header className="crm-settings-header">
          <span className="crm-settings-eyebrow">System Administration</span>
          <h1 className="crm-settings-title">Admin Settings</h1>
          <p className="crm-settings-subtitle">
            Configure agency profile branding and external advertising integrations.
          </p>
        </header>

        <div className="crm-settings-tabs" role="tablist" aria-label="Settings sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'profile'}
            className={`crm-settings-tab ${activeSection === 'profile' ? 'active' : ''}`}
            onClick={() => {
              if (activeSection !== 'profile') {
                if (isProfileDirty) setShowCancelModal(true);
                else setActiveSection('profile');
              }
            }}
          >
            <Building2 size={15} />
            <span>Agency Profile</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'integrations'}
            className={`crm-settings-tab ${activeSection === 'integrations' ? 'active' : ''}`}
            onClick={() => {
              if (activeSection !== 'integrations') {
                if (isProfileDirty) setShowCancelModal(true);
                else setActiveSection('integrations');
              }
            }}
          >
            <SlidersHorizontal size={15} />
            <span>Integrations</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'websites'}
            className={`crm-settings-tab ${activeSection === 'websites' ? 'active' : ''}`}
            onClick={() => {
              if (activeSection !== 'websites') {
                if (isProfileDirty) setShowCancelModal(true);
                else setActiveSection('websites');
              }
            }}
          >
            <Globe size={15} />
            <span>Website Integrations</span>
          </button>
        </div>

        {loading ? (
          <div className="crm-settings-card">
            <div className="crm-settings-loading">
              <div className="crm-settings-spinner" />
              <p>Loading agency settings…</p>
            </div>
          </div>
        ) : (
          <>
            {error && (
              <div className="crm-settings-alert error" role="alert">
                <AlertTriangle size={18} />
                <span>{error}</span>
              </div>
            )}

            {saveSuccess && (
              <div className="crm-settings-alert success" role="status">
                <CheckCircle2 size={18} />
                <span>Agency profile and branding updated successfully.</span>
              </div>
            )}

            {activeSection === 'profile' && (
              <section className="crm-settings-card">
                <form onSubmit={handleSave}>
                  <div className="crm-settings-section-head">
                    <h2>Agency Profile &amp; Branding</h2>
                    <p>Manage your agency business details and visual branding assets.</p>
                  </div>

                  <div className="crm-settings-logo-box">
                    <div className="crm-settings-logo-preview">
                      <img
                        src={displayLogoSrc}
                        alt="Agency Logo Preview"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = '/taha_logo.png';
                        }}
                      />
                    </div>

                    <div className="crm-settings-logo-copy">
                      <strong>Agency Logo</strong>
                      <p>
                        Upload a logo file from your computer (PNG, JPG, JPEG, SVG, or WebP, up to 5MB). Once saved, it will be stored securely in Supabase Storage and displayed across the navigation bar, login screen, and workspace.
                      </p>

                      <div className="crm-settings-logo-actions">
                        <input
                          type="file"
                          ref={fileInputRef}
                          onChange={handleLogoFileChange}
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          style={{ display: 'none' }}
                        />
                        <button
                          type="button"
                          className="crm-settings-secondary-btn"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload size={14} />
                          <span>Upload Logo</span>
                        </button>

                        {stagedLogoFile && (
                          <>
                            <span className="crm-settings-staged-chip">
                              <Check size={12} />
                              {stagedLogoFile.name} ({(stagedLogoFile.size / 1024).toFixed(0)} KB staged)
                            </span>
                            <button
                              type="button"
                              className="crm-settings-text-btn"
                              onClick={handleRevertLogo}
                            >
                              Revert
                            </button>
                          </>
                        )}

                        {!stagedLogoFile && isCustomLogo && (
                          <button
                            type="button"
                            className="crm-settings-text-btn danger"
                            onClick={handleRemoveLogo}
                          >
                            <Trash2 size={13} />
                            <span>Remove Custom Logo</span>
                          </button>
                        )}

                        {removeLogo && (
                          <>
                            <span className="crm-settings-remove-chip">
                              Custom logo will be removed on save (default restored)
                            </span>
                            <button
                              type="button"
                              className="crm-settings-text-btn"
                              onClick={handleRevertLogo}
                            >
                              Undo
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="crm-settings-form-grid">
                    <div className="crm-settings-field">
                      <label htmlFor="agency_name">Agency Name</label>
                      <input
                        id="agency_name"
                        type="text"
                        required
                        value={form.agency_name}
                        onChange={(e) => setForm({ ...form, agency_name: e.target.value })}
                        placeholder="Taha Media"
                      />
                      <small>The primary agency brand name shown across navigation and documents.</small>
                    </div>

                    <div className="crm-settings-field">
                      <label htmlFor="tagline">Tagline</label>
                      <input
                        id="tagline"
                        type="text"
                        value={form.tagline}
                        onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                        placeholder="Performance & Growth Marketing"
                      />
                      <small>A brief statement describing your agency focus.</small>
                    </div>

                    <div className="crm-settings-field">
                      <label htmlFor="contact_email">Official Email</label>
                      <input
                        id="contact_email"
                        type="email"
                        required
                        value={form.contact_email}
                        onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
                        placeholder="contact@taha.in"
                      />
                      <small>Primary email address for system correspondence.</small>
                    </div>

                    <div className="crm-settings-field">
                      <label htmlFor="contact_phone">Contact Number</label>
                      <input
                        id="contact_phone"
                        type="tel"
                        required
                        value={form.contact_phone}
                        onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
                        placeholder="+91 98765 43210"
                      />
                      <small>Official contact phone number.</small>
                    </div>

                    <div className="crm-settings-field full">
                      <label htmlFor="address">Business Address</label>
                      <textarea
                        id="address"
                        rows={2}
                        value={form.address}
                        onChange={(e) => setForm({ ...form, address: e.target.value })}
                        placeholder="Mumbai, Maharashtra, India"
                      />
                      <small>Physical or registered business address.</small>
                    </div>
                  </div>

                  <div className="crm-settings-footer">
                    <div>
                      {isProfileDirty && (
                        <div className="crm-settings-unsaved">
                          <span className="crm-settings-unsaved-dot" />
                          <span>Unsaved Changes</span>
                        </div>
                      )}
                    </div>

                    <div className="crm-settings-footer-actions">
                      <button
                        type="button"
                        className="crm-settings-secondary-btn"
                        disabled={!isProfileDirty || saving}
                        onClick={() => {
                          if (isProfileDirty) setShowCancelModal(true);
                        }}
                      >
                        Cancel
                      </button>

                      <button
                        type="submit"
                        className="crm-settings-primary-btn"
                        disabled={!isProfileDirty || saving}
                      >
                        {saving ? 'Saving…' : 'Save Changes'}
                      </button>
                    </div>
                  </div>
                </form>
              </section>
            )}

            {activeSection === 'integrations' && (
              <MetaFormsSection
                forms={settings?.meta_lead_forms ?? []}
                salesSpecializations={salesSpecializations}
                specializationLabels={specializationLabels}
                poolCounts={poolCounts}
                onFormsUpdated={(updatedForms) => {
                  if (settings) {
                    setSettings({ ...settings, meta_lead_forms: updatedForms });
                  }
                }}
                onReloadSettings={loadSettings}
              />
            )}

            {activeSection === 'websites' && (
              <WebsiteIntegrationsSection
                salesSpecializations={salesSpecializations}
                specializationLabels={specializationLabels}
                poolCounts={poolCounts}
              />
            )}
          </>
        )}

        {showCancelModal && (
          <div
            className="crm-settings-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !saving) setShowCancelModal(false);
            }}
          >
            <section
              className="crm-settings-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Discard unsaved changes"
            >
              <div className="crm-settings-modal-icon">
                <AlertTriangle size={22} />
              </div>
              <h3>Discard unsaved changes?</h3>
              <p>
                All modifications made to Agency Details will be reverted to the last saved configuration.
              </p>
              <div className="crm-settings-modal-footer">
                <button
                  type="button"
                  className="crm-settings-secondary-btn"
                  onClick={() => setShowCancelModal(false)}
                >
                  Keep editing
                </button>
                <button
                  type="button"
                  className="crm-settings-danger-btn"
                  onClick={confirmCancel}
                >
                  Discard changes
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
