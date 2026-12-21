export type WebsiteCustomFieldItem = {
  label: string;
  value: string;
};

export type WebsiteAttributionData = {
  version?: number;
  site_key?: string | null;
  site_label?: string | null;
  landing_page?: string | null;
  campaign?: string | null;
  page_url?: string | null;
  referrer?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  specialization_pool?: string | null;
  custom_fields: WebsiteCustomFieldItem[];
};

function cleanStr(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanHttpUrl(value: unknown): string | null {
  const str = cleanStr(value);
  if (!str) return null;
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return str;
  } catch {
    return null;
  }
}

/**
 * Safely normalizes `lead.website_metadata` JSONB for read-only display in Lead Details.
 * Returns null if no website attribution metadata is present.
 */
export function normalizeWebsiteAttribution(raw: unknown): WebsiteAttributionData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  const rawFields = Array.isArray(obj.custom_fields) ? obj.custom_fields : [];
  const customFields: WebsiteCustomFieldItem[] = [];

  for (const item of rawFields) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const label = cleanStr(rec.label);
    const value = cleanStr(rec.value);
    if (label && value) {
      customFields.push({ label, value });
    }
  }

  const normalized: WebsiteAttributionData = {
    version: typeof obj.version === 'number' ? obj.version : 1,
    site_key: cleanStr(obj.site_key),
    site_label: cleanStr(obj.site_label),
    landing_page: cleanStr(obj.landing_page),
    campaign: cleanStr(obj.campaign),
    page_url: cleanHttpUrl(obj.page_url),
    referrer: cleanHttpUrl(obj.referrer),
    utm_source: cleanStr(obj.utm_source),
    utm_medium: cleanStr(obj.utm_medium),
    utm_campaign: cleanStr(obj.utm_campaign),
    utm_content: cleanStr(obj.utm_content),
    utm_term: cleanStr(obj.utm_term),
    specialization_pool: cleanStr(obj.specialization_pool),
    custom_fields: customFields,
  };

  const hasAny = Boolean(
    normalized.site_key ||
      normalized.site_label ||
      normalized.landing_page ||
      normalized.campaign ||
      normalized.page_url ||
      normalized.utm_source ||
      normalized.utm_medium ||
      normalized.utm_campaign ||
      normalized.utm_content ||
      normalized.utm_term ||
      normalized.specialization_pool ||
      normalized.custom_fields.length > 0,
  );

  return hasAny ? normalized : null;
}
