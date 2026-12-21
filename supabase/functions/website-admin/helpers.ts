// Pure validation, origin normalization, and public site_key generation helpers
// for the `website-admin` Edge Function.

export const ALLOWED_SPECIALIZATIONS = [
  "performance_marketing",
  "personal_branding",
] as const;

export type SalesSpecialization = (typeof ALLOWED_SPECIALIZATIONS)[number];

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_ORIGINS_PER_SITE = 10;

export interface ValidatedWebsiteInput {
  name: string;
  primary_origin: string;
  allowed_origins: string[];
  default_specialization: SalesSpecialization;
  description: string;
  is_active: boolean;
}

/**
 * Generates a unique, random, URL-safe public site key (identifier only, never a secret).
 * Format: `site_<20 lowercase hex chars>` (25 chars total).
 */
export function generatePublicSiteKey(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `site_${hex}`;
}

/**
 * Strictly validates and normalizes a single website URL / origin.
 * Accepts:
 *   - https://<valid-domain> (custom domains, *.vercel.app, *.netlify.app, etc.)
 *   - http://localhost:<port> or http://127.0.0.1:<port> (local development)
 * Rejects:
 *   - wildcards (*), embedded credentials, non-http(s) protocols, non-localhost http://,
 *     invalid hostnames without a dot (except localhost).
 */
export function normalizeWebsiteOrigin(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("*")) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host.includes("..")) return null;

  const isLocal = host === "localhost" || host === "127.0.0.1";
  if (parsed.protocol === "http:" && !isLocal) {
    return null;
  }

  if (!isLocal) {
    // Must be a valid domain with at least one dot and valid TLD characters
    if (!host.includes(".") || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
      return null;
    }
    const tld = host.split(".").pop() || "";
    if (tld.length < 2 || !/^[a-z]{2,63}$/.test(tld)) {
      return null;
    }
  }

  return parsed.origin.toLowerCase();
}

/**
 * Parses one or more origins (string with comma/newline separation or string array).
 */
export function parseAndValidateOrigins(
  rawInput: unknown,
): { ok: true; origins: string[]; primaryOrigin: string } | { ok: false; error: string } {
  const rawList: string[] = [];
  if (typeof rawInput === "string") {
    for (const part of rawInput.split(/[\n,]+/)) {
      const clean = part.trim();
      if (clean) rawList.push(clean);
    }
  } else if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (typeof item === "string" && item.trim()) {
        rawList.push(item.trim());
      }
    }
  }

  if (rawList.length === 0) {
    return { ok: false, error: "At least one valid website URL / origin is required." };
  }
  if (rawList.length > MAX_ORIGINS_PER_SITE) {
    return { ok: false, error: `At most ${MAX_ORIGINS_PER_SITE} allowed origins can be configured per website.` };
  }

  const normalized: string[] = [];
  for (const raw of rawList) {
    if (raw.includes("*")) {
      return { ok: false, error: `Wildcard origins are not allowed ("${raw}"). Enter exact domains only.` };
    }
    const origin = normalizeWebsiteOrigin(raw);
    if (!origin) {
      return {
        ok: false,
        error: `Invalid website URL "${raw}". Use an exact https:// domain (e.g. https://mysite.vercel.app) or http://localhost:<port>.`,
      };
    }
    if (!normalized.includes(origin)) {
      normalized.push(origin);
    }
  }

  return {
    ok: true,
    origins: normalized,
    primaryOrigin: normalized[0],
  };
}

export function validateWebsiteAdminInput(
  body: Record<string, unknown>,
): { ok: true; data: ValidatedWebsiteInput } | { ok: false; error: string } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 120) {
    return { ok: false, error: "Website name must be between 2 and 120 characters." };
  }

  const originsInput = body.allowed_origins ?? body.website_url;
  const originRes = parseAndValidateOrigins(originsInput);
  if (!originRes.ok) {
    return originRes;
  }

  const rawSpec = typeof body.default_specialization === "string"
    ? body.default_specialization.trim().toLowerCase()
    : "";
  if (!(ALLOWED_SPECIALIZATIONS as readonly string[]).includes(rawSpec)) {
    return {
      ok: false,
      error: "Default specialization must be either performance_marketing or personal_branding.",
    };
  }

  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 500) {
    return { ok: false, error: "Description cannot exceed 500 characters." };
  }

  const is_active = body.is_active === undefined ? true : Boolean(body.is_active);

  return {
    ok: true,
    data: {
      name,
      primary_origin: originRes.primaryOrigin,
      allowed_origins: originRes.origins,
      default_specialization: rawSpec as SalesSpecialization,
      description,
      is_active,
    },
  };
}
