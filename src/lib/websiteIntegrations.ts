import type { SettingsSalesSpecialization } from '@/components/settings/MetaFormsSection';

export type WebsiteIntegration = {
  id: string;
  name: string;
  site_key: string;
  primary_origin: string;
  allowed_origins: string[];
  default_specialization: SettingsSalesSpecialization;
  description: string;
  is_active: boolean;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export const WEBSITE_LEAD_INTAKE_ENDPOINT =
  'https://eoxqivrmoecbfzyygryb.supabase.co/functions/v1/website-lead-intake';

export const MAX_ORIGINS_PER_SITE = 10;

export function normalizeWebsiteOrigin(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('*')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host.includes('..')) return null;

  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol === 'http:' && !isLocal) return null;

  if (!isLocal) {
    if (!host.includes('.') || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
    const tld = host.split('.').pop() || '';
    if (tld.length < 2 || !/^[a-z]{2,63}$/.test(tld)) return null;
  }

  return parsed.origin.toLowerCase();
}

export function parseWebsiteOriginsInput(
  rawText: string,
): { ok: true; origins: string[]; primaryOrigin: string } | { ok: false; error: string } {
  const parts = rawText
    .split(/[\n,]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return { ok: false, error: 'Enter at least one exact website URL (e.g. https://mysite.vercel.app).' };
  }
  if (parts.length > MAX_ORIGINS_PER_SITE) {
    return { ok: false, error: `Maximum ${MAX_ORIGINS_PER_SITE} allowed origins per website.` };
  }

  const origins: string[] = [];
  for (const raw of parts) {
    if (raw.includes('*')) {
      return { ok: false, error: `Wildcard origins are not allowed ("${raw}"). Enter exact domains only.` };
    }
    const norm = normalizeWebsiteOrigin(raw);
    if (!norm) {
      return {
        ok: false,
        error: `Invalid URL "${raw}". Use an exact https:// domain (custom, Vercel, or Netlify) or http://localhost:<port>.`,
      };
    }
    if (!origins.includes(norm)) origins.push(norm);
  }

  return { ok: true, origins, primaryOrigin: origins[0] };
}

export function validateWebsiteForm(input: {
  name: string;
  originsText: string;
  defaultSpecialization: string;
  description: string;
}): string | null {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) {
    return 'Website name must be between 2 and 120 characters.';
  }
  const originsRes = parseWebsiteOriginsInput(input.originsText);
  if (!originsRes.ok) return originsRes.error;
  if (
    input.defaultSpecialization !== 'performance_marketing' &&
    input.defaultSpecialization !== 'personal_branding'
  ) {
    return 'Please select a default specialization.';
  }
  if (input.description.trim().length > 500) {
    return 'Description cannot exceed 500 characters.';
  }
  return null;
}

export function formatWebsiteDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function buildClaudeIntegrationPrompt(
  site: WebsiteIntegration,
  specializationLabel: string,
): string {
  const originsList = site.allowed_origins.join(', ');
  return `Connect this React/Vite website enquiry form to the Taha Media CRM Website Lead Intake API.

## Connection Details
- Website Name: ${site.name}
- Endpoint URL: ${WEBSITE_LEAD_INTAKE_ENDPOINT}
- HTTP Method: POST
- Public Site Key: ${site.site_key}
- Allowed Origin(s): ${originsList}
- Default Sales Routing Pool: ${specializationLabel} (enforced server-side)

## Strict Security Rules
1. NEVER include any Supabase service-role key, Supabase anon key, database URL, or private secret in the frontend code or .env files.
2. Call the permanent endpoint URL directly with standard browser fetch().
3. The site_key ("${site.site_key}") is a public website identifier only — not an authentication secret.
4. Do not send a custom specialization override; routing is enforced server-side.

## Required Headers
- Content-Type: application/json
- Idempotency-Key: <UUID generated once per submission attempt via crypto.randomUUID()>

## Idempotency & Retry Behaviour
- Generate one UUID per form submission attempt (store it in component state/ref).
- Reuse the SAME Idempotency-Key if the user retries after a network timeout or 5xx error so duplicate leads are never created.
- Reset the Idempotency-Key only after a successful 201 or 200 response (or when the form is cleared).

## JSON Request Body
Required fields:
- site_key: "${site.site_key}"
- name: string (2–120 chars)
- phone: string (10–15 digits, e.g. "+91 9876543210")

Optional fields:
- email: string
- service: string (optional service label)
- landing_page: string (e.g. slug or page identifier)
- campaign: string (default to utm_campaign from URL query params)
- utm_source, utm_medium, utm_campaign, utm_content, utm_term: strings parsed from window.location.search
- page_url: window.location.href
- referrer: document.referrer || undefined
- message: string (max 2000 chars)
- custom_fields: Record<string, string | string[]> (optional extra form answers, max 15 keys)
- hp: string (hidden honeypot input rendered off-screen; must remain empty for real users)

## Expected Responses
- 201 Created: { "success": true, "duplicate": false } -> Show thank-you state and reset form + Idempotency-Key.
- 200 OK: { "success": true, "duplicate": true } -> Already received; treat as success and show thank-you state.
- 400 Bad Request: { "success": false, "error": "..." } -> Show validation message to the visitor.
- 403 Forbidden: Origin not allowlisted or website currently inactive in CRM.
- 413 Payload Too Large: Body exceeds 16 KB.
- 429 Too Many Requests: Rate limit reached; ask visitor to try again shortly.
- 500 Internal Server Error: Show friendly retry message while keeping the same Idempotency-Key.

Please implement the form submission handler, UTM capture, hidden honeypot field, loading/error/success states, and clean idempotency retry handling.`;
}
