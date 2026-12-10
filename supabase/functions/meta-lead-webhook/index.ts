// Supabase Edge Function: meta-lead-webhook
// Direct Meta Instant Forms Webhook Handler
// 1. Handles GET verification handshake from Meta (hub.mode, hub.verify_token, hub.challenge)
// 2. Validates POST webhook signatures using X-Hub-Signature-256 (HMAC-SHA256) and META_APP_SECRET
// 3. Fallback support for WEBHOOK_SECRET via x-webhook-secret / Bearer token
// 4. Unpacks Meta leadgen notifications (single/multiple entry and changes)
// 5. Validates Page ID (909333612260598) and Form ID (14-18 digits)
// 6. Enforces agency_settings whitelist and HMAC-SHA256 registry signature verification
// 7. Fetches lead details via Meta Graph API v26.0 using META_PAGE_ACCESS_TOKEN
// 8. Normalizes field_data, preserves duplicate prevention (meta_lead_id) and round-robin assignment

import { createClient } from "npm:@supabase/supabase-js@2.45.6";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, x-webhook-secret, x-hub-signature-256",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status = 400, details?: Record<string, unknown>) {
  return json({ success: false, error: message, ...details }, status);
}

/**
 * Constant-time string comparison to prevent timing attacks.
 * Supported across all modern ECMAScript/Deno runtimes via TextEncoder.
 */
function secureCompare(a: string | null | undefined, b: string | null | undefined): boolean {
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

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.");
  }
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

const TAHA_PAGE_ID = "909333612260598";
const FORM_ID_REGEX = /^\d{14,18}$/;
const ALLOWED_SPECIALIZATIONS = ["performance_marketing", "personal_branding"] as const;
type SalesSpecialization = typeof ALLOWED_SPECIALIZATIONS[number];

/**
 * Deterministic Canonical JSON stringification for Form Registry HMAC.
 * Preserves legacy 6-key payload when specialization is unset, and includes
 * specialization in strict ASCII key order when mapped:
 * id, meta_form_name, [specialization], status, verified_at, verified_by, verified_page_id
 */
function canonicalizeFormPayload(data: {
  id: string;
  meta_form_name: string;
  status: "active" | "inactive";
  specialization?: string | null;
  verified_at: string;
  verified_by: string;
  verified_page_id: string;
}): string {
  const cleanSpec = typeof data.specialization === "string" ? data.specialization.trim().toLowerCase() : "";
  if (cleanSpec) {
    return JSON.stringify({
      id: String(data.id || "").trim(),
      meta_form_name: String(data.meta_form_name || "").trim(),
      specialization: cleanSpec,
      status: data.status,
      verified_at: String(data.verified_at || "").trim(),
      verified_by: String(data.verified_by || "").trim(),
      verified_page_id: String(data.verified_page_id || "").trim(),
    });
  }
  return JSON.stringify({
    id: String(data.id || "").trim(),
    meta_form_name: String(data.meta_form_name || "").trim(),
    status: data.status,
    verified_at: String(data.verified_at || "").trim(),
    verified_by: String(data.verified_by || "").trim(),
    verified_page_id: String(data.verified_page_id || "").trim(),
  });
}

/**
 * Computes HMAC-SHA256 hex signature using Web Crypto API.
 */
async function computeHmacSha256(
  payload: string,
  secretKey: string
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface MetaFieldData {
  name?: string;
  label?: string;
  question?: string;
  field_name?: string;
  values?: unknown[];
  value?: unknown;
}

type SupportedFieldContainer = MetaFieldData[] | Record<string, unknown> | string;

const DEFAULT_MANUAL_ENRICH_WINDOW_DAYS = 7;
const MIN_STANDARD_PHONE_DIGITS = 10;
const MIN_EXPLICIT_INTL_PHONE_DIGITS = 8;
const MAX_E164_PHONE_DIGITS = 15;
const TERMINAL_LEAD_STATUSES = new Set(["converted", "lost", "unqualified"]);

type CanonicalService =
  | { kind: "performance_marketing" }
  | { kind: "personal_branding" }
  | { kind: "both" }
  | { kind: "unspecified" }
  | { kind: "custom"; value: string };

/**
 * Webhook enrichment window defaults to 7 days and can be overridden via
 * MANUAL_ENRICH_WINDOW_DAYS (frontend duplicate warning uses the 7-day default).
 */
function resolveManualEnrichWindowDays(): number {
  const raw = Deno.env.get("MANUAL_ENRICH_WINDOW_DAYS")?.trim();
  if (!raw) return DEFAULT_MANUAL_ENRICH_WINDOW_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 365) {
    return DEFAULT_MANUAL_ENRICH_WINDOW_DAYS;
  }
  return parsed;
}

function normalizeLeadName(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeLeadPhone(value: string): string {
  const trimmed = value.trim();
  let digits = trimmed.replace(/\D/g, "");
  // Normalize international '00' dialing prefix (e.g. 0091..., 00971...)
  if (trimmed.startsWith("00") && digits.startsWith("00") && digits.length > 2) {
    digits = digits.slice(2);
  }
  // Treat Indian +91 / 0091 prefix (12 digits) or leading-zero local (11 digits) as 10-digit local number,
  // while preserving legitimate international numbers intact.
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

function isMatchablePhone(rawValue: string, normalizedDigits: string): boolean {
  if (!normalizedDigits || normalizedDigits.length > MAX_E164_PHONE_DIGITS) {
    return false;
  }
  if (normalizedDigits.length >= MIN_STANDARD_PHONE_DIGITS) {
    return true;
  }
  // Only allow 8-9 digit international numbers with an explicit '+' or '00' prefix.
  // Never allow bare 7-digit partial phone numbers to qualify as identity matches.
  const trimmed = rawValue.trim();
  const hasExplicitIntlPrefix = trimmed.startsWith("+") || trimmed.startsWith("00");
  return hasExplicitIntlPrefix && normalizedDigits.length >= MIN_EXPLICIT_INTL_PHONE_DIGITS;
}

function isEligibleEnrichmentStatus(status?: string | null): boolean {
  const clean = (status || "").trim().toLowerCase();
  return clean.length > 0 && !TERMINAL_LEAD_STATUSES.has(clean);
}

function isWithinEnrichmentWindow(
  candidateTimestamp?: string | null,
  incomingTimestamp?: string | null,
  windowDays = DEFAULT_MANUAL_ENRICH_WINDOW_DAYS,
): boolean {
  if (!candidateTimestamp || !incomingTimestamp) return false;
  const candidateMs = new Date(candidateTimestamp).getTime();
  const incomingMs = new Date(incomingTimestamp).getTime();
  if (Number.isNaN(candidateMs) || Number.isNaN(incomingMs)) return false;
  const windowMs = windowDays * 24 * 60 * 60 * 1000;
  return Math.abs(candidateMs - incomingMs) <= windowMs;
}

function normalizeCanonicalService(
  raw?: string | null,
  fallbackSpecialization?: SalesSpecialization | null,
): CanonicalService {
  const clean = (raw || "").normalize("NFKC").trim().toLowerCase();
  const primary = clean.split("|")[0].trim();
  const token = primary.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

  if (
    !token ||
    token === "not specified" ||
    token === "meta form lead" ||
    token === "meta lead" ||
    token === "n/a" ||
    token === "none"
  ) {
    if (fallbackSpecialization === "performance_marketing") return { kind: "performance_marketing" };
    if (fallbackSpecialization === "personal_branding") return { kind: "personal_branding" };
    return { kind: "unspecified" };
  }

  if (
    token === "both" ||
    token === "pm and pb" ||
    token === "pb and pm" ||
    token === "performance marketing and personal branding"
  ) {
    return { kind: "both" };
  }

  if (
    token === "performance marketing" ||
    token === "rap" ||
    token === "rap program" ||
    token.startsWith("rap ") ||
    token === "pm"
  ) {
    return { kind: "performance_marketing" };
  }

  if (
    token === "personal branding" ||
    token === "pb" ||
    token === "pb program" ||
    token.startsWith("pb ")
  ) {
    return { kind: "personal_branding" };
  }

  return { kind: "custom", value: token };
}

function areServicesCompatible(
  manualService: CanonicalService,
  incomingService: CanonicalService,
): boolean {
  if (manualService.kind === "unspecified" || incomingService.kind === "unspecified") {
    return true;
  }
  if (manualService.kind === "both") {
    return (
      incomingService.kind === "performance_marketing" ||
      incomingService.kind === "personal_branding" ||
      incomingService.kind === "both"
    );
  }
  if (incomingService.kind === "both") {
    return (
      manualService.kind === "performance_marketing" ||
      manualService.kind === "personal_branding"
    );
  }
  if (manualService.kind !== incomingService.kind) {
    return false;
  }
  if (manualService.kind === "custom" && incomingService.kind === "custom") {
    return manualService.value === incomingService.value;
  }
  return true;
}

function appendMetaNotesSafely(
  existingNotes: string | null | undefined,
  incomingNotes: string,
): string {
  const existing = (existingNotes || "").trim();
  const incoming = incomingNotes.trim();
  if (!incoming) return existing;
  if (!existing) return incoming;
  if (existing.includes(incoming)) return existing;
  return `${existing}\n\n${incoming}`;
}

const STANDARD_SERVICE_KEYS = new Set([
  "service",
  "service_interest",
  "interested_service",
  "service_name",
  "package",
  "interested_in",
]);

function isGenericServicePlaceholder(value?: string | null): boolean {
  if (!value || typeof value !== "string") return true;
  const clean = value.trim().toLowerCase();
  return (
    !clean ||
    clean === "meta form lead" ||
    clean === "meta lead" ||
    clean === "not specified" ||
    clean === "n/a" ||
    clean === "none"
  );
}

function formatFieldValues(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (item === null || item === undefined) return "";
        if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
          return String(item).trim();
        }
        return "";
      })
      .filter(Boolean)
      .join(", ");
  }
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
    return String(raw).trim();
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (obj.values !== undefined) return formatFieldValues(obj.values);
    if (obj.value !== undefined) return formatFieldValues(obj.value);
  }
  return "";
}

function extractFieldValuesArray(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      for (const v of extractFieldValuesArray(item)) {
        if (!out.includes(v)) out.push(v);
      }
    }
    return out;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof raw === "number" || typeof raw === "boolean") {
    return [String(raw)];
  }
  if (typeof raw === "object") {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const formatted = formatFieldValues(v);
      if (formatted) parts.push(`${k}: ${formatted}`);
    }
    return parts;
  }
  return [];
}

function parseFieldContainer(
  container: unknown,
  allowJsonString = true,
): Array<{ label: string; value: string; values: string[] }> {
  if (container === null || container === undefined) return [];

  if (typeof container === "string") {
    if (!allowJsonString) return [];
    const trimmed = container.trim();
    if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return parseFieldContainer(parsed, false);
    } catch {
      return [];
    }
  }

  const entries: Array<{ label: string; value: string; values: string[] }> = [];

  if (Array.isArray(container)) {
    for (const item of container) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const obj = item as MetaFieldData;
      const rawLabel = [obj.label, obj.question, obj.name, obj.field_name].find(
        (candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0,
      );
      if (!rawLabel) continue;
      const label = rawLabel.trim();

      const rawSource = obj.values !== undefined ? obj.values : obj.value;
      const values = extractFieldValuesArray(rawSource);
      const value = values.join(", ");
      if (!value) continue;

      entries.push({ label, value, values });
    }
    return entries;
  }

  if (typeof container === "object") {
    for (const [rawKey, rawVal] of Object.entries(container as Record<string, unknown>)) {
      const label = rawKey.trim();
      if (!label) continue;
      const values = extractFieldValuesArray(rawVal);
      const value = values.join(", ");
      if (!value) continue;
      entries.push({ label, value, values });
    }
  }

  return entries;
}

function extractFromFieldContainers(containers: Array<unknown>) {
  let name = "";
  let firstName = "";
  let lastName = "";
  let phone = "";
  let email = "";
  let service = "";
  const unmapped: string[] = [];
  const structuredResponses: Array<{ label: string; values: string[] }> = [];
  const seenUnmapped = new Set<string>();

  for (const container of containers) {
    const entries = parseFieldContainer(container);
    for (const { label, value, values } of entries) {
      const key = label.toLowerCase().replace(/[\s-]+/g, "_");

      if (["full_name", "name"].includes(key)) {
        if (!name) name = value;
      } else if (key === "first_name") {
        if (!firstName) firstName = value;
      } else if (key === "last_name") {
        if (!lastName) lastName = value;
      } else if (["phone_number", "phone", "mobile_number", "mobile", "contact_number"].includes(key)) {
        if (!phone) phone = value;
      } else if (["email", "email_address"].includes(key)) {
        if (!email) email = value;
      } else if (STANDARD_SERVICE_KEYS.has(key)) {
        if (!isGenericServicePlaceholder(value)) {
          if (!service) {
            service = value;
          } else {
            const dedupeKey = `${label.toLowerCase()}::${value.toLowerCase()}`;
            if (!seenUnmapped.has(dedupeKey)) {
              seenUnmapped.add(dedupeKey);
              unmapped.push(`${label}: ${value}`);
              structuredResponses.push({ label, values });
            }
          }
        }
      } else {
        const dedupeKey = `${label.toLowerCase()}::${value.toLowerCase()}`;
        if (!seenUnmapped.has(dedupeKey)) {
          seenUnmapped.add(dedupeKey);
          unmapped.push(`${label}: ${value}`);
          structuredResponses.push({ label, values });
        }
      }
    }
  }

  if (!name && (firstName || lastName)) {
    name = [firstName, lastName].filter(Boolean).join(" ").trim();
  }

  return { name, phone, email, service, unmapped, structuredResponses };
}

function resolveLeadService(
  explicitService: string,
  extractedService: string,
  formSpecialization: SalesSpecialization | null,
  matchedForm: { name?: string; meta_form_name?: string } | null,
  jobFormName?: string,
): string {
  if (!isGenericServicePlaceholder(explicitService)) {
    return explicitService.trim();
  }
  if (!isGenericServicePlaceholder(extractedService)) {
    return extractedService.trim();
  }
  if (formSpecialization === "performance_marketing") {
    return "Performance Marketing";
  }
  if (formSpecialization === "personal_branding") {
    return "Personal Branding";
  }
  const formLabel = String(matchedForm?.name || matchedForm?.meta_form_name || jobFormName || "").trim();
  if (!isGenericServicePlaceholder(formLabel)) {
    return formLabel;
  }
  return "Not specified";
}

interface NormalizedLeadJob {
  leadgen_id: string | null;
  form_id: string;
  page_id: string;
  created_time?: string | number;
  ad_id?: string;
  adgroup_id?: string;
  campaign_id?: string;
  // Supported field containers (never blindly reading arbitrary top-level keys)
  field_data?: SupportedFieldContainer;
  custom_fields?: SupportedFieldContainer;
  answers?: SupportedFieldContainer;
  name?: string;
  phone?: string;
  email?: string;
  service?: string;
  source?: string;
  notes?: string;
  form_name?: string;
  campaign_name?: string;
  ad_name?: string;
  assigned_to?: string;
  created_by?: string;
}

Deno.serve(async (req: Request) => {
  // CORS Preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  // =========================================================================
  // 1. Meta Webhook Verification Handshake (GET)
  // =========================================================================
  if (req.method === "GET") {
    const url = new URL(req.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    if (mode === "subscribe") {
      const verifyToken = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN")?.trim();
      if (!verifyToken) {
        console.error("[meta-lead-webhook] CRITICAL: META_WEBHOOK_VERIFY_TOKEN is not configured in Edge Function secrets.");
        return new Response("Server configuration error: Verification token unconfigured.", {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "text/plain" },
        });
      }

      if (token && secureCompare(token.trim(), verifyToken)) {
        return new Response(challenge ?? "", {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "text/plain" },
        });
      }

      return new Response("Forbidden: Invalid verification token.", {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "text/plain" },
      });
    }

    return errorResponse("Invalid webhook verification request.", 400);
  }

  // Only POST is accepted for incoming notifications
  if (req.method !== "POST") {
    return errorResponse("Method not allowed. Only GET and POST requests are accepted.", 405);
  }

  try {
    // Read raw body text for exact cryptographic signature verification
    const rawBody = await req.text();
    if (!rawBody || !rawBody.trim()) {
      return errorResponse("Empty request body.", 400);
    }

    // =========================================================================
    // 2. Webhook Authentication
    //    Primary: X-Hub-Signature-256 with META_APP_SECRET
    //    Fallback: x-webhook-secret or Bearer with WEBHOOK_SECRET
    // =========================================================================
    const hubSignature = req.headers.get("x-hub-signature-256");
    const appSecret = Deno.env.get("META_APP_SECRET")?.trim();
    let isAuthenticated = false;

    if (hubSignature) {
      if (!appSecret) {
        console.error("[meta-lead-webhook] CRITICAL: META_APP_SECRET is not configured in Edge Function secrets.");
        return errorResponse("Server configuration error: Webhook signature verification is unconfigured.", 500);
      }

      const expectedSig = await computeHmacSha256(rawBody, appSecret);
      if (secureCompare(hubSignature.trim(), `sha256=${expectedSig}`)) {
        isAuthenticated = true;
      } else {
        return errorResponse("Unauthorized. Invalid webhook signature.", 401);
      }
    } else {
      // Fallback authentication (supports internal testing & webhook secret caller)
      const configuredSecret = Deno.env.get("WEBHOOK_SECRET")?.trim();
      const headerSecret = req.headers.get("x-webhook-secret");
      const authHeader = req.headers.get("Authorization");
      const bearerSecret = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

      if (configuredSecret) {
        if (
          (headerSecret !== null && secureCompare(headerSecret.trim(), configuredSecret)) ||
          (bearerSecret !== null && secureCompare(bearerSecret, configuredSecret))
        ) {
          isAuthenticated = true;
        }
      }

      if (!isAuthenticated) {
        return errorResponse("Unauthorized. Missing or invalid webhook authentication.", 401);
      }
    }

    // =========================================================================
    // 3. Parse JSON Payload & Normalize Notifications
    // =========================================================================
    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return errorResponse("Invalid JSON payload.", 400);
    }

    if (!payload || typeof payload !== "object") {
      return errorResponse("Request body must be a JSON object.", 400);
    }

    const leadJobs: NormalizedLeadJob[] = [];

    // Case A: Native Direct Meta Notification structure
    if (payload.object === "page" && Array.isArray(payload.entry)) {
      for (const entry of payload.entry) {
        const entryPageId = String(entry.id || "").trim();
        if (Array.isArray(entry.changes)) {
          for (const change of entry.changes) {
            if (change.field === "leadgen" && change.value) {
              const val = change.value;
              leadJobs.push({
                leadgen_id: val.leadgen_id ? String(val.leadgen_id).trim() : null,
                form_id: val.form_id ? String(val.form_id).trim() : "",
                page_id: val.page_id ? String(val.page_id).trim() : entryPageId,
                created_time: val.created_time,
                ad_id: val.ad_id ? String(val.ad_id).trim() : undefined,
                adgroup_id: val.adgroup_id ? String(val.adgroup_id).trim() : undefined,
              });
            }
          }
        }
      }
    } else {
      // Case B: Direct / Flat payload format (explicit allowlist + supported containers only)
      const rawMetaId = payload.meta_lead_id ?? payload.leadgen_id ?? payload.lead_id ?? payload.id ?? null;
      leadJobs.push({
        leadgen_id: rawMetaId !== null && rawMetaId !== undefined ? String(rawMetaId).trim() : null,
        form_id: (payload.form_id ?? payload.formId ?? "").toString().trim(),
        page_id: (payload.page_id ?? payload.pageId ?? "").toString().trim(),
        created_time: payload.received_at || payload.created_time || payload.timestamp,
        field_data: payload.field_data,
        custom_fields: payload.custom_fields,
        answers: payload.answers,
        name: payload.name || payload.full_name || (payload.first_name ? `${payload.first_name} ${payload.last_name || ""}`.trim() : ""),
        phone: payload.phone || payload.phone_number || payload.mobile || payload.contact_number,
        email: payload.email || payload.email_address,
        service: payload.service || payload.service_interest || payload.interested_service || payload.service_name || payload.package,
        source: payload.source,
        notes: payload.notes,
        form_name: payload.form_name,
        campaign_name: payload.campaign_name,
        ad_name: payload.ad_name,
        assigned_to: payload.assigned_to,
        created_by: payload.created_by,
      });
    }

    if (leadJobs.length === 0) {
      return json({ success: true, processed: 0, message: "No leadgen changes found in payload." }, 200);
    }

    const supabase = adminClient();

    // Cache approved forms from agency_settings once per request batch
    let settingsRow: any = null;
    const { data: defaultRow, error: defaultErr } = await supabase
      .from("agency_settings")
      .select("meta_lead_forms")
      .eq("id", "default")
      .maybeSingle();

    if (!defaultErr && defaultRow) {
      settingsRow = defaultRow;
    } else {
      const { data: fallbackRow, error: fallbackErr } = await supabase
        .from("agency_settings")
        .select("meta_lead_forms")
        .order("id", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (fallbackErr) {
        console.error("Warning: Error fetching agency_settings fallback:", fallbackErr.message);
      }
      settingsRow = fallbackRow;
    }

    const approvedForms: any[] = Array.isArray(settingsRow?.meta_lead_forms) ? settingsRow.meta_lead_forms : [];
    const hmacSecret = Deno.env.get("META_FORM_REGISTRY_HMAC_SECRET")?.trim();
    const metaPageToken = Deno.env.get("META_PAGE_ACCESS_TOKEN")?.trim();

    const results = [];

    // =========================================================================
    // 4. Process Each Lead Job
    // =========================================================================
    for (const job of leadJobs) {
      // 4.1 Page ID Verification
      if (!job.page_id || job.page_id !== TAHA_PAGE_ID) {
        console.warn(`[meta-lead-webhook] Discarded lead: Invalid or missing page_id '${job.page_id}'`);
        results.push({
          success: true,
          ignored: true,
          reason: "invalid_or_missing_page_id",
          message: `Lead ignored: page_id is required and must match Taha Media Page ID (${TAHA_PAGE_ID}).`,
        });
        continue;
      }

      // 4.2 Form ID Verification
      if (!job.form_id || !FORM_ID_REGEX.test(job.form_id)) {
        console.warn(`[meta-lead-webhook] Discarded lead: Invalid or missing form_id '${job.form_id}'`);
        results.push({
          success: true,
          ignored: true,
          reason: "invalid_or_missing_form_id",
          message: "Lead ignored: form_id is required and must be a valid 14-18 digit numeric ID.",
        });
        continue;
      }

      // 4.3 Whitelist Verification
      const matchedForm = approvedForms.find((f) => String(f.id).trim() === job.form_id) || null;
      if (!matchedForm) {
        console.warn(`[meta-lead-webhook] Discarded lead from unapproved form ID '${job.form_id}'`);
        results.push({
          success: true,
          ignored: true,
          reason: "unapproved_form",
          message: `Lead ignored: Form ID '${job.form_id}' is not an approved Meta lead form.`,
        });
        continue;
      }

      // 4.4 Defense-in-depth: Verify Page ID attribution stored in registry
      if (matchedForm.verified_page_id && matchedForm.verified_page_id !== TAHA_PAGE_ID) {
        console.warn(`[meta-lead-webhook] Discarded lead: Form '${job.form_id}' attributed to foreign Page '${matchedForm.verified_page_id}'`);
        results.push({
          success: true,
          ignored: true,
          reason: "invalid_form_page_attribution",
          message: `Lead ignored: Form '${job.form_id}' belongs to an unapproved Page.`,
        });
        continue;
      }

      // 4.5 Mandatory Registry HMAC Verification (Fail-Closed)
      if (!hmacSecret) {
        console.error("[meta-lead-webhook] CRITICAL: META_FORM_REGISTRY_HMAC_SECRET is not configured. Webhook rejecting lead (fail closed).");
        results.push({
          success: true,
          ignored: true,
          reason: "registry_verification_unavailable",
          message: "Lead ignored: Cryptographic form registry verification is not configured.",
        });
        continue;
      }

      if (!matchedForm.verification_sig || typeof matchedForm.verification_sig !== "string" || !matchedForm.verification_sig.trim()) {
        console.error(`[meta-lead-webhook] SECURITY ALERT: Form '${job.form_id}' has no cryptographic signature in registry.`);
        results.push({
          success: true,
          ignored: true,
          reason: "tampered_or_unverified_form_record",
          message: `Lead ignored: Form '${job.form_id}' is unsigned or unverified.`,
        });
        continue;
      }

      const canonicalPayload = canonicalizeFormPayload({
        id: matchedForm.id,
        meta_form_name: matchedForm.meta_form_name || matchedForm.name,
        status: matchedForm.status,
        specialization: matchedForm.specialization ?? null,
        verified_at: matchedForm.verified_at,
        verified_by: matchedForm.verified_by,
        verified_page_id: matchedForm.verified_page_id || TAHA_PAGE_ID,
      });

      const expectedSig = await computeHmacSha256(canonicalPayload, hmacSecret);
      if (!secureCompare(matchedForm.verification_sig.trim(), expectedSig)) {
        console.error(`[meta-lead-webhook] SECURITY ALERT: Form '${job.form_id}' failed canonical HMAC verification.`);
        results.push({
          success: true,
          ignored: true,
          reason: "tampered_or_unverified_form_record",
          message: `Lead ignored: Form '${job.form_id}' failed cryptographic verification check.`,
        });
        continue;
      }

      // 4.6 Active Status Enforcement
      if (matchedForm.status !== "active") {
        console.warn(`[meta-lead-webhook] Discarded lead from deactivated form ID '${job.form_id}' (${matchedForm.name})`);
        results.push({
          success: true,
          ignored: true,
          reason: "inactive_form",
          message: `Lead ignored: Form '${matchedForm.name}' (${job.form_id}) is currently deactivated.`,
        });
        continue;
      }

      // Resolve configured sales specialization (null preserves legacy unmapped behavior)
      const rawFormSpec = typeof matchedForm.specialization === "string"
        ? matchedForm.specialization.trim().toLowerCase()
        : "";
      const formSpecialization: SalesSpecialization | null | "INVALID" = rawFormSpec
        ? ((ALLOWED_SPECIALIZATIONS as readonly string[]).includes(rawFormSpec)
          ? (rawFormSpec as SalesSpecialization)
          : "INVALID")
        : null;

      if (formSpecialization === "INVALID") {
        console.warn(`[meta-lead-webhook] Discarded lead: Form '${job.form_id}' has unsupported specialization '${rawFormSpec}'.`);
        results.push({
          success: true,
          ignored: true,
          reason: "invalid_form_specialization",
          message: `Lead ignored: Form '${job.form_id}' has an invalid specialization configuration.`,
        });
        continue;
      }

      // 4.7 Duplicate Check (Idempotency for Meta Webhook retries)
      if (job.leadgen_id) {
        const { data: existingLead, error: lookupErr } = await supabase
          .from("leads")
          .select("id, name, phone, email, source, service, status, assigned_to, meta_lead_id, created_at")
          .eq("meta_lead_id", job.leadgen_id)
          .maybeSingle();

        if (lookupErr) {
          console.error("Error checking duplicate lead:", lookupErr.message);
        } else if (existingLead) {
          results.push({
            success: true,
            duplicate: true,
            message: `Lead with meta_lead_id '${job.leadgen_id}' already exists. No duplicate created.`,
            lead: existingLead,
          });
          continue;
        }
      }

      // 4.8 Extract pre-supplied field_data first (Make.com / flat payloads), then
      //     fetch via Meta Graph API v26.0 only if contact info is still missing.
      let leadName = (job.name || "").trim();
      let leadPhone = (job.phone || "").trim();
      let leadEmail = (job.email || "").trim().toLowerCase();
      const explicitService = (job.service || "").trim();
      let extractedService = "";
      const unmappedFields: string[] = [];
      const structuredMetaResponses: Array<{ label: string; values: string[] }> = [];
      const seenUnmapped = new Set<string>();

      const appendUnmapped = (
        entries: string[],
        structuredEntries: Array<{ label: string; values: string[] }> = [],
      ) => {
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const dedupeKey = entry.toLowerCase();
          if (!seenUnmapped.has(dedupeKey)) {
            seenUnmapped.add(dedupeKey);
            unmappedFields.push(entry);
            if (structuredEntries[i]) {
              structuredMetaResponses.push(structuredEntries[i]);
            }
          }
        }
      };

      if (job.field_data !== undefined || job.custom_fields !== undefined || job.answers !== undefined) {
        const extracted = extractFromFieldContainers([job.field_data, job.custom_fields, job.answers]);
        if (!leadName) leadName = extracted.name;
        if (!leadPhone) leadPhone = extracted.phone;
        if (!leadEmail && extracted.email) leadEmail = extracted.email.toLowerCase();
        if (!extractedService && extracted.service) extractedService = extracted.service;
        appendUnmapped(extracted.unmapped, extracted.structuredResponses);
      }

      if ((!leadName || !leadPhone) && job.leadgen_id) {
        if (!metaPageToken) {
          console.error("[meta-lead-webhook] CRITICAL: META_PAGE_ACCESS_TOKEN is not configured in Edge Function secrets.");
          return errorResponse("Server configuration error: Meta Page Access Token is unconfigured.", 500);
        }

        const graphUrl = `https://graph.facebook.com/v26.0/${job.leadgen_id}?access_token=${encodeURIComponent(metaPageToken)}`;
        let graphData: any;
        try {
          const graphRes = await fetch(graphUrl);
          graphData = await graphRes.json();
          if (!graphRes.ok || graphData.error) {
            const errCode = graphData.error?.code || graphRes.status;
            console.error(`[meta-lead-webhook] Graph API lead fetch failed for leadgen_id ${job.leadgen_id}: code ${errCode}`);
            return errorResponse(`Failed to retrieve lead details from Meta: ${graphData.error?.message || graphRes.status}`, 502);
          }
        } catch (fetchErr: any) {
          console.error(`[meta-lead-webhook] Network error during Graph API lead fetch for ${job.leadgen_id}:`, fetchErr.message || fetchErr);
          return errorResponse("Failed to connect to Meta Graph API.", 502);
        }

        const extracted = extractFromFieldContainers([graphData.field_data]);
        if (!leadName) leadName = extracted.name;
        if (!leadPhone) leadPhone = extracted.phone;
        if (!leadEmail && extracted.email) leadEmail = extracted.email.toLowerCase();
        if (!extractedService && extracted.service) extractedService = extracted.service;
        appendUnmapped(extracted.unmapped, extracted.structuredResponses);
      }

      if (!leadName) {
        leadName = `Meta Lead ${job.leadgen_id || job.form_id}`;
      }

      if (!leadPhone) {
        console.warn(`[meta-lead-webhook] Discarded lead: Missing phone number for leadgen_id ${job.leadgen_id}`);
        results.push({
          success: false,
          error: "Lead phone number is required but was not provided or could not be retrieved from Meta.",
        });
        continue;
      }

      const leadService = resolveLeadService(
        explicitService,
        extractedService,
        formSpecialization,
        matchedForm,
        job.form_name,
      );

      const ALLOWED_SOURCES = ["Meta Ads", "Referral", "Phone Call", "Other"] as const;
      let leadSource: "Meta Ads" | "Referral" | "Phone Call" | "Other" = "Meta Ads";
      if (job.source && ALLOWED_SOURCES.includes(job.source as any)) {
        leadSource = job.source as any;
      }

      // Timestamp parsing
      let receivedAt: string;
      if (job.created_time) {
        const rawTime = typeof job.created_time === "number" ? job.created_time * 1000 : job.created_time;
        const parsed = new Date(rawTime);
        receivedAt = isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
      } else {
        receivedAt = new Date().toISOString();
      }

      // Store structured Meta Form Responses separately from editable salesperson Internal Notes
      const explicitJobNotes = job.notes && typeof job.notes === "string" ? job.notes.trim() : "";
      const formDisplayName = matchedForm.name || matchedForm.meta_form_name || job.form_name || null;
      const metaFormResponses: Record<string, unknown> = {
        version: 1,
        form_id: job.form_id || null,
        form_name: formDisplayName,
        page_id: TAHA_PAGE_ID,
        specialization_pool: formSpecialization
          ? (formSpecialization === "performance_marketing" ? "Performance Marketing" : "Personal Branding")
          : null,
        responses: structuredMetaResponses,
      };
      if (job.campaign_name) metaFormResponses.campaign_name = job.campaign_name;
      if (job.campaign_id) metaFormResponses.campaign_id = job.campaign_id;
      if (job.ad_name) metaFormResponses.ad_name = job.ad_name;
      if (job.ad_id) metaFormResponses.ad_id = job.ad_id;
      if (job.adgroup_id) metaFormResponses.adgroup_id = job.adgroup_id;

      // 4.85 Safe Manual-Lead Enrichment (7-day symmetric window + service compatibility + active status).
      // Enriches only when there is exactly one active, non-terminal manual lead matching
      // normalized full name, normalized phone, compatible service, and the timestamp window.
      // Never merges on phone alone; ambiguous or non-matching enquiries fall through to new-lead routing.
      if (job.leadgen_id) {
        const normalizedIncomingName = normalizeLeadName(leadName);
        const normalizedIncomingPhone = normalizeLeadPhone(leadPhone);
        const enrichWindowDays = resolveManualEnrichWindowDays();
        const incomingReceivedMs = new Date(receivedAt).getTime();

        if (
          normalizedIncomingName &&
          isMatchablePhone(leadPhone, normalizedIncomingPhone) &&
          !Number.isNaN(incomingReceivedMs)
        ) {
          const windowMs = enrichWindowDays * 24 * 60 * 60 * 1000;
          const windowStartIso = new Date(incomingReceivedMs - windowMs).toISOString();
          const windowEndIso = new Date(incomingReceivedMs + windowMs).toISOString();
          const incomingCanonicalService = normalizeCanonicalService(leadService, formSpecialization);

          const { data: manualCandidates, error: candidateLookupError } = await supabase
            .from("leads")
            .select("id, name, phone, email, service, status, notes, meta_lead_id, created_at, deleted_at")
            .is("meta_lead_id", null)
            .is("deleted_at", null)
            .not("status", "in", "(converted,lost,unqualified)")
            .gte("created_at", windowStartIso)
            .lte("created_at", windowEndIso);

          if (candidateLookupError) {
            console.error("Error checking manual lead candidates:", candidateLookupError.message);
            return errorResponse("Could not safely check for an existing manual lead. Please retry.", 500);
          }

          const matchingManualLeads = (manualCandidates || []).filter((candidate: any) => {
            if (!candidate || candidate.deleted_at || candidate.meta_lead_id) return false;
            if (!isEligibleEnrichmentStatus(candidate.status)) return false;
            if (normalizeLeadName(String(candidate.name || "")) !== normalizedIncomingName) return false;
            const candidatePhoneRaw = String(candidate.phone || "");
            const candidatePhoneNorm = normalizeLeadPhone(candidatePhoneRaw);
            if (!isMatchablePhone(candidatePhoneRaw, candidatePhoneNorm) || candidatePhoneNorm !== normalizedIncomingPhone) return false;
            if (!isWithinEnrichmentWindow(candidate.created_at, receivedAt, enrichWindowDays)) return false;
            const candidateCanonicalService = normalizeCanonicalService(candidate.service);
            return areServicesCompatible(candidateCanonicalService, incomingCanonicalService);
          });

          if (matchingManualLeads.length === 1) {
            const manualLead = matchingManualLeads[0];

            // Preserve all sales workflow & history fields (assigned_to, status, follow_up_date,
            // next_follow_up_at, qualification_status, notes, created_at, created_by, call logs, clients).
            // Store structured Meta responses separately in `meta_form_responses` without touching salesperson notes.
            const updatePayload: Record<string, unknown> = {
              meta_lead_id: job.leadgen_id,
              source: "Meta Ads",
              meta_form_responses: metaFormResponses,
            };
            if (explicitJobNotes) {
              updatePayload.notes = appendMetaNotesSafely(manualLead.notes, explicitJobNotes);
            }
            if (!manualLead.email && leadEmail) {
              updatePayload.email = leadEmail;
            }
            if (
              isGenericServicePlaceholder(manualLead.service) &&
              !isGenericServicePlaceholder(leadService)
            ) {
              updatePayload.service = leadService;
            }

            const { data: enrichedLead, error: enrichError } = await supabase
              .from("leads")
              .update(updatePayload)
              .eq("id", manualLead.id)
              .is("meta_lead_id", null)
              .is("deleted_at", null)
              .not("status", "in", "(converted,lost,unqualified)")
              .select()
              .maybeSingle();

            if (enrichError) {
              if (enrichError.code === "23505") {
                const { data: concurrentDuplicate } = await supabase
                  .from("leads")
                  .select("id, name, phone, email, source, service, status, assigned_to, meta_lead_id, created_at")
                  .eq("meta_lead_id", job.leadgen_id)
                  .maybeSingle();
                results.push({
                  success: true,
                  duplicate: true,
                  message: "This Meta lead was already processed by a concurrent request.",
                  lead: concurrentDuplicate,
                });
                continue;
              }
              console.error("Error enriching manual lead:", enrichError.message);
              return errorResponse("Could not safely enrich the existing manual lead.", 500);
            }

            if (enrichedLead) {
              results.push({
                success: true,
                duplicate: false,
                enriched: true,
                message: "Matched one eligible manual lead within the enrichment window; Meta details were appended without altering sales workflow.",
                lead: enrichedLead,
              });
              continue;
            }

            // Conditional update affected 0 rows: re-check whether THIS exact Meta Lead ID
            // was already linked/inserted by a concurrent request.
            const { data: linkedLead, error: linkedLookupError } = await supabase
              .from("leads")
              .select("id, name, phone, email, source, service, status, assigned_to, meta_lead_id, created_at")
              .eq("meta_lead_id", job.leadgen_id)
              .maybeSingle();
            if (linkedLookupError) {
              console.error("Error checking concurrent Meta lead link:", linkedLookupError.message);
              return errorResponse("Could not confirm whether this Meta lead was already processed. Please retry.", 500);
            }
            if (linkedLead) {
              results.push({
                success: true,
                duplicate: true,
                message: "This Meta lead was already linked by a concurrent request.",
                lead: linkedLead,
              });
              continue;
            }

            // A different Meta Lead ID claimed the manual record (or it was closed/deleted mid-flight).
            // Fall through to normal new-lead insertion and specialization-pool routing so no enquiry is lost.
            console.warn(`[meta-lead-webhook] Manual lead candidate changed mid-flight for leadgen_id ${job.leadgen_id}; proceeding with new lead creation.`);
          } else if (matchingManualLeads.length > 1) {
            console.warn(`[meta-lead-webhook] Ambiguous manual enrichment (${matchingManualLeads.length} eligible candidates for form ${job.form_id}); creating a new lead instead of merging.`);
          }
        }
      }

      // 4.9 Salesperson Round-Robin Assignment
      let assignedTo: string | null = null;
      if (job.assigned_to && typeof job.assigned_to === "string") {
        const { data: assignedProfile } = await supabase
          .from("profiles")
          .select("id")
          .eq("id", job.assigned_to)
          .eq("is_active", true)
          .maybeSingle();
        if (assignedProfile) assignedTo = assignedProfile.id;
      }

      if (!assignedTo) {
        const rpcArgs = formSpecialization ? { p_specialization: formSpecialization } : undefined;
        const { data: nextSalesId, error: rpcError } = rpcArgs
          ? await supabase.rpc("assign_next_salesperson", rpcArgs)
          : await supabase.rpc("assign_next_salesperson");
        if (rpcError) {
          console.error("Warning: assign_next_salesperson failed:", rpcError.message);
        } else if (nextSalesId) {
          assignedTo = nextSalesId;
        }
      }

      // 4.10 Lead Creator Resolution
      let createdBy: string | null = null;
      if (job.created_by && typeof job.created_by === "string") {
        const { data: creatorProfile } = await supabase
          .from("profiles")
          .select("id")
          .eq("id", job.created_by)
          .maybeSingle();
        if (creatorProfile) createdBy = creatorProfile.id;
      }

      if (!createdBy) {
        const { data: adminProfile } = await supabase
          .from("profiles")
          .select("id")
          .eq("role", "admin")
          .eq("is_active", true)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (adminProfile) createdBy = adminProfile.id;
      }

      if (!createdBy) {
        return errorResponse("Configuration error: No active admin profile found to assign as lead creator.", 500);
      }

      // 4.11 Lead Insertion
      const insertPayload = {
        name: leadName,
        phone: leadPhone,
        email: leadEmail || null,
        source: leadSource,
        service: leadService,
        status: "new",
        notes: explicitJobNotes,
        meta_form_responses: metaFormResponses,
        received_at: receivedAt,
        meta_lead_id: job.leadgen_id,
        assigned_to: assignedTo,
        created_by: createdBy,
      };

      const { data: newLead, error: insertError } = await supabase
        .from("leads")
        .insert(insertPayload)
        .select()
        .maybeSingle();

      if (insertError) {
        // Concurrency duplicate handling (code 23505)
        if (insertError.code === "23505" && job.leadgen_id) {
          const { data: duplicateLead } = await supabase
            .from("leads")
            .select("id, name, phone, email, source, service, status, assigned_to, meta_lead_id, created_at")
            .eq("meta_lead_id", job.leadgen_id)
            .maybeSingle();
          results.push({
            success: true,
            duplicate: true,
            message: `Lead with meta_lead_id '${job.leadgen_id}' was created by a concurrent request.`,
            lead: duplicateLead,
          });
          continue;
        }

        console.error("Error creating lead in database:", insertError.message);
        return errorResponse(`Could not create lead: ${insertError.message}`, 500);
      }

      results.push({
        success: true,
        duplicate: false,
        message: "Lead created and assigned successfully.",
        lead: newLead,
      });
    }

    if (results.length === 1) {
      const single = results[0];
      const status = single.success ? (single.duplicate || single.ignored || single.enriched ? 200 : 201) : 400;
      return json(single, status);
    }

    return json({ success: true, results }, 200);

  } catch (err: any) {
    console.error("Unhandled webhook exception:", err.message || err);
    return errorResponse(err instanceof Error ? err.message : "Internal server error", 500);
  }
});
