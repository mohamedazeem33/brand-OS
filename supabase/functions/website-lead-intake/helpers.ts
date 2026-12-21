// Pure validation, normalization, CORS, site-registry, and idempotency helpers
// for the Website Lead Intake Edge Function.

export const ALLOWED_SPECIALIZATIONS = [
  "performance_marketing",
  "personal_branding",
] as const;

export type SalesSpecialization = (typeof ALLOWED_SPECIALIZATIONS)[number];

export interface WebsiteSiteConfig {
  label?: string;
  allowed_origins: string[];
  default_specialization?: SalesSpecialization | null;
  default_service?: string;
  active?: boolean;
}

export type WebsiteSitesRegistry = Record<string, WebsiteSiteConfig>;

export interface WebsiteMetadata {
  version: 1;
  site_key: string;
  site_label: string | null;
  landing_page: string | null;
  campaign: string | null;
  page_url: string | null;
  referrer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  specialization_pool: string | null;
  custom_fields: Array<{ label: string; value: string }>;
}

export interface ValidatedWebsiteLead {
  siteKey: string;
  siteConfig: WebsiteSiteConfig;
  name: string;
  phone: string;
  normalizedPhone: string;
  email: string | null;
  service: string;
  specialization: SalesSpecialization | null;
  message: string;
  clientIdempotencyKey: string | null;
  websiteMetadata: WebsiteMetadata;
}

export const MAX_BODY_BYTES = 16 * 1024; // 16 KB
export const MIN_STANDARD_PHONE_DIGITS = 10;
export const MIN_EXPLICIT_INTL_PHONE_DIGITS = 8;
export const MAX_E164_PHONE_DIGITS = 15;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SITE_KEY_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/i;
const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9._:-]{8,128}$/;

/**
 * Constant-time string comparison to prevent timing attacks.
 */
export function secureCompare(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  const enc = new TextEncoder();
  const aBuf = enc.encode(a);
  const bBuf = enc.encode(b);
  if (aBuf.byteLength !== bBuf.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBuf.byteLength; i++) {
    diff |= aBuf[i] ^ bBuf[i];
  }
  return diff === 0;
}

/**
 * Computes lowercase SHA-256 hex digest using Web Crypto API.
 */
export async function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Reuses the exact phone normalization rules from meta-lead-webhook:
 * strips non-digits, handles 00 prefix, normalizes Indian +91 / 0-prefixed local numbers
 * to 10 digits while preserving legitimate international numbers.
 */
export function normalizeLeadPhone(value: string): string {
  const trimmed = value.trim();
  let digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("00") && digits.startsWith("00") && digits.length > 2) {
    digits = digits.slice(2);
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

export function isMatchablePhone(rawValue: string, normalizedDigits: string): boolean {
  if (!normalizedDigits || normalizedDigits.length > MAX_E164_PHONE_DIGITS) {
    return false;
  }
  if (normalizedDigits.length >= MIN_STANDARD_PHONE_DIGITS) {
    return true;
  }
  const trimmed = rawValue.trim();
  const hasExplicitIntlPrefix = trimmed.startsWith("+") || trimmed.startsWith("00");
  return hasExplicitIntlPrefix && normalizedDigits.length >= MIN_EXPLICIT_INTL_PHONE_DIGITS;
}

export function isGenericServicePlaceholder(value?: string | null): boolean {
  if (!value || typeof value !== "string") return true;
  const clean = value.trim().toLowerCase();
  return (
    !clean ||
    clean === "meta form lead" ||
    clean === "meta lead" ||
    clean === "website lead" ||
    clean === "not specified" ||
    clean === "n/a" ||
    clean === "none"
  );
}

/**
 * Reuses canonical service normalization to derive a specialization pool when not
 * explicitly configured on the site or payload.
 */
export function deriveSpecializationFromService(
  rawService?: string | null,
): SalesSpecialization | null {
  const clean = (rawService || "").normalize("NFKC").trim().toLowerCase();
  const primary = clean.split("|")[0].trim();
  const token = primary.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

  if (
    token === "performance marketing" ||
    token === "rap" ||
    token === "rap program" ||
    token.startsWith("rap ") ||
    token === "pm"
  ) {
    return "performance_marketing";
  }

  if (
    token === "personal branding" ||
    token === "pb" ||
    token === "pb program" ||
    token.startsWith("pb ")
  ) {
    return "personal_branding";
  }

  return null;
}

export function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    // Allow http ONLY for localhost / 127.0.0.1
    if (
      parsed.protocol === "http:" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "127.0.0.1"
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseOriginAllowlist(rawCsv: string | null | undefined): Set<string> {
  const set = new Set<string>();
  if (!rawCsv) return set;
  for (const part of rawCsv.split(",")) {
    const normalized = normalizeOrigin(part);
    if (normalized) set.add(normalized);
  }
  return set;
}

export function parseSitesRegistry(rawJson: string | null | undefined): WebsiteSitesRegistry | null {
  if (!rawJson || !rawJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const registry: WebsiteSitesRegistry = {};
    for (const [rawKey, rawCfg] of Object.entries(parsed as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (!SITE_KEY_REGEX.test(key)) continue;
      if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) continue;
      const cfg = rawCfg as Record<string, unknown>;
      const origins: string[] = [];
      if (Array.isArray(cfg.allowed_origins)) {
        for (const o of cfg.allowed_origins) {
          const norm = normalizeOrigin(typeof o === "string" ? o : null);
          if (norm && !origins.includes(norm)) origins.push(norm);
        }
      }
      const rawSpec = typeof cfg.default_specialization === "string"
        ? cfg.default_specialization.trim().toLowerCase()
        : "";
      const defaultSpec: SalesSpecialization | null = (ALLOWED_SPECIALIZATIONS as readonly string[]).includes(rawSpec)
        ? (rawSpec as SalesSpecialization)
        : null;

      registry[key] = {
        label: typeof cfg.label === "string" && cfg.label.trim() ? cfg.label.trim().slice(0, 120) : undefined,
        allowed_origins: origins,
        default_specialization: defaultSpec,
        default_service: typeof cfg.default_service === "string" && cfg.default_service.trim()
          ? cfg.default_service.trim().slice(0, 120)
          : undefined,
        active: cfg.active !== false,
      };
    }
    return Object.keys(registry).length > 0 ? registry : null;
  } catch {
    return null;
  }
}

export interface WebsiteIntegrationRow {
  site_key: string;
  name: string;
  allowed_origins: string[];
  default_specialization: SalesSpecialization;
  is_active: boolean;
}

export function defaultServiceForSpecialization(
  spec: SalesSpecialization | null | undefined,
): string | undefined {
  if (spec === "performance_marketing") return "Performance Marketing";
  if (spec === "personal_branding") return "Personal Branding";
  return undefined;
}

/**
 * Converts a `public.website_integrations` database row into a normalized WebsiteSiteConfig.
 */
export function mapDbRowToSiteConfig(row: WebsiteIntegrationRow): WebsiteSiteConfig {
  const origins: string[] = [];
  if (Array.isArray(row.allowed_origins)) {
    for (const o of row.allowed_origins) {
      const norm = normalizeOrigin(o);
      if (norm && !origins.includes(norm)) origins.push(norm);
    }
  }
  const spec = (ALLOWED_SPECIALIZATIONS as readonly string[]).includes(row.default_specialization)
    ? row.default_specialization
    : null;
  return {
    label: row.name?.trim() || undefined,
    allowed_origins: origins,
    default_specialization: spec,
    default_service: defaultServiceForSpecialization(spec),
    active: Boolean(row.is_active),
  };
}

export function isOriginAllowedForSite(
  originHeader: string | null,
  siteConfig: WebsiteSiteConfig,
  globalAllowlist: Set<string>,
): string | null {
  const normalized = normalizeOrigin(originHeader);
  if (!normalized) return null;
  if (siteConfig.allowed_origins.length > 0) {
    return siteConfig.allowed_origins.includes(normalized) ? normalized : null;
  }
  return globalAllowlist.has(normalized) ? normalized : null;
}

export function isOriginAllowedAny(
  originHeader: string | null,
  registry: WebsiteSitesRegistry | null,
  globalAllowlist: Set<string>,
): string | null {
  const normalized = normalizeOrigin(originHeader);
  if (!normalized) return null;
  if (globalAllowlist.has(normalized)) return normalized;
  if (registry) {
    for (const cfg of Object.values(registry)) {
      if (cfg.active !== false && cfg.allowed_origins.includes(normalized)) {
        return normalized;
      }
    }
  }
  return null;
}

export function isHoneypotTriggered(payload: Record<string, unknown>): boolean {
  for (const field of ["hp", "website", "_honey", "honeypot"]) {
    const val = payload[field];
    if (typeof val === "string" && val.trim().length > 0) {
      return true;
    }
  }
  return false;
}

function cleanOptionalText(val: unknown, maxLen: number): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function cleanOptionalUrl(val: unknown, maxLen = 500): string | null {
  const str = cleanOptionalText(val, maxLen);
  if (!str) return null;
  try {
    const u = new URL(str);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return str;
  } catch {
    return null;
  }
}

function sanitizeCustomFields(raw: unknown): Array<{ label: string; value: string }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const entries: Array<{ label: string; value: string }> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (entries.length >= 15) break;
    const label = k.trim().slice(0, 80);
    if (!label) continue;
    let value = "";
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      value = String(v).trim();
    } else if (Array.isArray(v)) {
      value = v
        .filter((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean")
        .map((item) => String(item).trim())
        .filter(Boolean)
        .join(", ");
    }
    if (!value) continue;
    entries.push({ label, value: value.slice(0, 500) });
  }
  return entries;
}

export function validateWebsiteLeadPayload(
  payload: Record<string, unknown>,
  headerSiteKey: string | null,
  headerIdempotencyKey: string | null,
  registry: WebsiteSitesRegistry,
): { ok: true; data: ValidatedWebsiteLead } | { ok: false; status: number; error: string } {
  const rawSiteKey =
    (typeof payload.site_key === "string" ? payload.site_key.trim() : "") ||
    (headerSiteKey ? headerSiteKey.trim() : "");

  if (!rawSiteKey || !SITE_KEY_REGEX.test(rawSiteKey)) {
    return { ok: false, status: 403, error: "Invalid or missing site_key." };
  }

  const siteConfig = registry[rawSiteKey];
  if (!siteConfig || siteConfig.active === false) {
    return { ok: false, status: 403, error: "Unregistered or inactive site_key." };
  }

  const rawName = typeof payload.name === "string" ? payload.name.trim() : "";
  if (rawName.length < 2 || rawName.length > 120) {
    return { ok: false, status: 400, error: "Please provide a valid full name (2–120 characters)." };
  }

  const rawPhone = typeof payload.phone === "string" ? payload.phone.trim() : "";
  const normalizedPhone = normalizeLeadPhone(rawPhone);
  if (!rawPhone || !isMatchablePhone(rawPhone, normalizedPhone)) {
    return { ok: false, status: 400, error: "Please provide a valid phone number." };
  }

  let email: string | null = null;
  if (payload.email !== undefined && payload.email !== null && String(payload.email).trim() !== "") {
    const cleanEmail = String(payload.email).trim().toLowerCase();
    if (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      return { ok: false, status: 400, error: "Please provide a valid email address." };
    }
    email = cleanEmail;
  }

  // Specialization resolution:
  // When the registered website has a configured default_specialization, it is AUTHORITATIVE
  // and CANNOT be overridden by an arbitrary frontend request payload.
  let specialization: SalesSpecialization | null = siteConfig.default_specialization ?? null;
  if (
    !specialization &&
    payload.specialization !== undefined &&
    payload.specialization !== null &&
    String(payload.specialization).trim() !== ""
  ) {
    const rawSpec = String(payload.specialization).trim().toLowerCase();
    if (!(ALLOWED_SPECIALIZATIONS as readonly string[]).includes(rawSpec)) {
      return { ok: false, status: 400, error: "Invalid specialization value." };
    }
    specialization = rawSpec as SalesSpecialization;
  }

  const explicitService = cleanOptionalText(payload.service, 120);
  if (!specialization && explicitService) {
    specialization = deriveSpecializationFromService(explicitService);
  }

  let resolvedService = "Not specified";
  if (explicitService && !isGenericServicePlaceholder(explicitService)) {
    resolvedService = explicitService;
  } else if (siteConfig.default_service && !isGenericServicePlaceholder(siteConfig.default_service)) {
    resolvedService = siteConfig.default_service;
  } else if (specialization === "performance_marketing") {
    resolvedService = "Performance Marketing";
  } else if (specialization === "personal_branding") {
    resolvedService = "Personal Branding";
  }

  const message = cleanOptionalText(payload.message ?? payload.notes, 2000) ?? "";

  const rawIdemp =
    (headerIdempotencyKey ? headerIdempotencyKey.trim() : "") ||
    (typeof payload.submission_id === "string" ? payload.submission_id.trim() : "") ||
    (typeof payload.idempotency_key === "string" ? payload.idempotency_key.trim() : "");

  let clientIdempotencyKey: string | null = null;
  if (rawIdemp) {
    if (!IDEMPOTENCY_KEY_REGEX.test(rawIdemp)) {
      return { ok: false, status: 400, error: "Invalid submission_id / Idempotency-Key format." };
    }
    clientIdempotencyKey = `web:${rawSiteKey}:${rawIdemp}`;
  }

  const websiteMetadata: WebsiteMetadata = {
    version: 1,
    site_key: rawSiteKey,
    site_label: siteConfig.label ?? null,
    landing_page: cleanOptionalText(payload.landing_page, 150),
    campaign: cleanOptionalText(payload.campaign ?? payload.utm_campaign, 150),
    page_url: cleanOptionalUrl(payload.page_url, 500),
    referrer: cleanOptionalUrl(payload.referrer, 500),
    utm_source: cleanOptionalText(payload.utm_source, 150),
    utm_medium: cleanOptionalText(payload.utm_medium, 150),
    utm_campaign: cleanOptionalText(payload.utm_campaign, 150),
    utm_content: cleanOptionalText(payload.utm_content, 150),
    utm_term: cleanOptionalText(payload.utm_term, 150),
    specialization_pool: specialization
      ? (specialization === "performance_marketing" ? "Performance Marketing" : "Personal Branding")
      : null,
    custom_fields: sanitizeCustomFields(payload.custom_fields),
  };

  return {
    ok: true,
    data: {
      siteKey: rawSiteKey,
      siteConfig,
      name: rawName,
      phone: rawPhone,
      normalizedPhone,
      email,
      service: resolvedService,
      specialization,
      message,
      clientIdempotencyKey,
      websiteMetadata,
    },
  };
}

/**
 * Resolves the final idempotency key: uses client-supplied submission_id when present,
 * otherwise derives a 10-minute deterministic hash to prevent double-click/retry duplicates
 * while allowing genuine repeat enquiries later.
 */
export async function resolveIdempotencyKey(
  data: Pick<ValidatedWebsiteLead, "siteKey" | "normalizedPhone" | "service" | "clientIdempotencyKey">,
  nowMs: number = Date.now(),
): Promise<string> {
  if (data.clientIdempotencyKey) {
    return data.clientIdempotencyKey;
  }
  const tenMinuteBucket = Math.floor(nowMs / (10 * 60 * 1000));
  const digest = await sha256Hex(
    `${data.siteKey}|${data.normalizedPhone}|${data.service.toLowerCase()}|${tenMinuteBucket}`,
  );
  return `web:${data.siteKey}:auto:${digest.slice(0, 32)}`;
}
