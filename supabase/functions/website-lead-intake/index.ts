// Supabase Edge Function: website-lead-intake
// Reusable Website / Landing Page Enquiry Intake Endpoint
// - Completely independent from meta-lead-webhook (zero Meta behavior altered)
// - Enforces registered site_key + strict Origin allowlist (or server secret)
// - Validates fields, normalizes phone/service, checks honeypot & durable rate limits
// - Deduplicates via idempotency_key (returning minimal response without leaking PII)
// - Routes leads via existing public.assign_next_salesperson(p_specialization)
// - Stores source='Website', meta_lead_id=NULL, meta_form_responses=NULL, website_metadata=JSONB

import { createClient } from "npm:@supabase/supabase-js@2.45.6";
import {
  isHoneypotTriggered,
  isOriginAllowedAny,
  isOriginAllowedForSite,
  mapDbRowToSiteConfig,
  MAX_BODY_BYTES,
  resolveIdempotencyKey,
  secureCompare,
  sha256Hex,
  validateWebsiteLeadPayload,
  type WebsiteIntegrationRow,
  type WebsiteSitesRegistry,
} from "./helpers.ts";

const RATE_LIMIT_IP_WINDOW_SECONDS = 60;
const RATE_LIMIT_IP_MAX_REQUESTS = 5;
const RATE_LIMIT_PHONE_WINDOW_SECONDS = 3600;
const RATE_LIMIT_PHONE_MAX_REQUESTS = 3;

function buildCorsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, x-site-key, x-website-secret",
    "Vary": "Origin",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  allowedOrigin: string | null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(allowedOrigin),
      "Content-Type": "application/json",
    },
  });
}

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function extractClientIp(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * Loads the live website registry strictly from `public.website_integrations`.
 * The database registry is the sole authoritative source of truth so no unregistered
 * or legacy env-secret site can bypass CRM admin registration or deactivation.
 */
async function loadLiveRegistry(
  supabase: ReturnType<typeof adminClient>,
): Promise<{ ok: true; registry: WebsiteSitesRegistry } | { ok: false }> {
  const { data, error } = await supabase
    .from("website_integrations")
    .select("site_key, name, allowed_origins, default_specialization, is_active");

  if (error) {
    console.error("[website-lead-intake] Failed to load website_integrations registry:", error.message);
    return { ok: false };
  }

  const registry: WebsiteSitesRegistry = {};
  for (const row of (data ?? []) as WebsiteIntegrationRow[]) {
    if (row?.site_key) {
      registry[row.site_key.trim()] = mapDbRowToSiteConfig(row);
    }
  }
  return { ok: true, registry };
}

Deno.serve(async (req: Request) => {
  const originHeader = req.headers.get("origin");
  const emptyGlobalAllowlist = new Set<string>();

  let supabase: ReturnType<typeof adminClient>;
  try {
    supabase = adminClient();
  } catch (err) {
    console.error("[website-lead-intake] CRITICAL:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, error: "Service temporarily unavailable." }, 500, null);
  }

  const loaded = await loadLiveRegistry(supabase);
  if (!loaded.ok) {
    return jsonResponse({ success: false, error: "Service temporarily unavailable." }, 500, null);
  }
  const registry = loaded.registry;

  // 1. CORS Preflight
  if (req.method === "OPTIONS") {
    const matchedOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
    if (!matchedOrigin) {
      return new Response(null, { status: 403, headers: buildCorsHeaders(null) });
    }
    return new Response(null, { status: 204, headers: buildCorsHeaders(matchedOrigin) });
  }

  if (req.method !== "POST") {
    const matchedOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
    return jsonResponse({ success: false, error: "Method not allowed." }, 405, matchedOrigin);
  }

  // Fail closed if no sites are registered at all
  if (Object.keys(registry).length === 0) {
    return jsonResponse({ success: false, error: "Unregistered or inactive site_key." }, 403, null);
  }

  try {
    // 2. Enforce body size limit before JSON parsing
    const rawBody = await req.text();
    if (!rawBody || !rawBody.trim()) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
      return jsonResponse({ success: false, error: "Empty request body." }, 400, preOrigin);
    }
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
      return jsonResponse({ success: false, error: "Request payload too large." }, 413, preOrigin);
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not-object");
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      const preOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
      return jsonResponse({ success: false, error: "Invalid JSON payload." }, 400, preOrigin);
    }

    // 3. Verify site_key and strict Origin allowlist (or server secret) BEFORE field validation
    const rawSiteKey =
      (typeof payload.site_key === "string" ? payload.site_key.trim() : "") ||
      (req.headers.get("x-site-key")?.trim() || "");
    const siteConfig = rawSiteKey ? registry[rawSiteKey] : undefined;
    if (!siteConfig || siteConfig.active === false) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, emptyGlobalAllowlist);
      return jsonResponse({ success: false, error: "Unregistered or inactive site_key." }, 403, preOrigin);
    }

    const serverSecret = Deno.env.get("WEBSITE_LEAD_SERVER_SECRET")?.trim();
    const providedSecret = req.headers.get("x-website-secret")?.trim() || null;
    const hasValidServerSecret = Boolean(
      serverSecret && providedSecret && secureCompare(providedSecret, serverSecret),
    );

    let matchedOrigin: string | null = null;
    if (originHeader) {
      matchedOrigin = isOriginAllowedForSite(originHeader, siteConfig, emptyGlobalAllowlist);
      if (!matchedOrigin && !hasValidServerSecret) {
        return jsonResponse({ success: false, error: "Origin not allowed for this site." }, 403, null);
      }
    } else if (!hasValidServerSecret) {
      return jsonResponse({ success: false, error: "Forbidden." }, 403, null);
    }

    // 4. Silent Honeypot drop (runs before field validation so bots get no validation feedback)
    if (isHoneypotTriggered(payload)) {
      return jsonResponse({ success: true }, 200, matchedOrigin);
    }

    // 5. Validate payload fields
    const validation = validateWebsiteLeadPayload(
      payload,
      req.headers.get("x-site-key"),
      req.headers.get("idempotency-key"),
      registry,
    );

    if (!validation.ok) {
      return jsonResponse({ success: false, error: validation.error }, validation.status, matchedOrigin);
    }

    const leadData = validation.data;

    // 6. IP Abuse Protection (runs first to guard against flood/probing from a single IP)
    const ipHash = await sha256Hex(`ip:${extractClientIp(req)}`);
    const { data: ipAllowed, error: ipRlErr } = await supabase.rpc(
      "check_website_lead_rate_limit",
      {
        p_bucket_key: `ip:${ipHash.slice(0, 32)}`,
        p_window_seconds: RATE_LIMIT_IP_WINDOW_SECONDS,
        p_max_requests: RATE_LIMIT_IP_MAX_REQUESTS,
      },
    );

    if (ipRlErr) {
      console.error("[website-lead-intake] IP rate-limit check failed:", ipRlErr.message);
      return jsonResponse({ success: false, error: "Could not process request. Please try again." }, 500, matchedOrigin);
    }
    if (ipAllowed === false) {
      return jsonResponse({ success: false, error: "Too many requests. Please try again later." }, 429, matchedOrigin);
    }

    // 7. Idempotency pre-check BEFORE phone quota so legitimate retries of an already-accepted
    //    submission never consume phone submission quota or advance round-robin routing.
    const idempotencyKey = await resolveIdempotencyKey(leadData);
    const { data: existingIdemp, error: idempErr } = await supabase
      .from("leads")
      .select("id")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (idempErr) {
      console.error("[website-lead-intake] Idempotency lookup failed:", idempErr.message);
      return jsonResponse({ success: false, error: "Could not process request. Please try again." }, 500, matchedOrigin);
    }
    if (existingIdemp) {
      return jsonResponse({ success: true, duplicate: true }, 200, matchedOrigin);
    }

    // 8. Atomic Idempotency Claim + Phone Quota + Specialization Round-Robin + Lead & Note Creation
    //    Checking phone quota inside the idempotency-locked RPC guarantees concurrent identical
    //    submissions create at most 1 lead, consume at most 1 phone quota entry, advance
    //    round-robin at most once, and roll back cleanly on any insert failure.
    const phoneHash = await sha256Hex(`phone:${leadData.siteKey}:${leadData.normalizedPhone}`);
    const { data: atomicRows, error: atomicError } = await supabase.rpc(
      "create_website_lead_atomic",
      {
        p_idempotency_key: idempotencyKey,
        p_name: leadData.name,
        p_phone: leadData.phone,
        p_email: leadData.email,
        p_service: leadData.service,
        p_specialization: leadData.specialization,
        p_website_metadata: leadData.websiteMetadata,
        p_initial_note: leadData.message || null,
        p_phone_bucket_key: `phone:${phoneHash.slice(0, 32)}`,
        p_phone_window_seconds: RATE_LIMIT_PHONE_WINDOW_SECONDS,
        p_phone_max_requests: RATE_LIMIT_PHONE_MAX_REQUESTS,
      },
    );

    if (atomicError) {
      console.error("[website-lead-intake] Atomic lead creation failed:", atomicError.message);
      return jsonResponse({ success: false, error: "Could not submit enquiry. Please try again." }, 500, matchedOrigin);
    }

    const resultRow = Array.isArray(atomicRows) ? atomicRows[0] : atomicRows;
    if (resultRow?.duplicate) {
      return jsonResponse({ success: true, duplicate: true }, 200, matchedOrigin);
    }
    if (resultRow?.rate_limited) {
      return jsonResponse({ success: false, error: "Too many submissions for this phone number. Please try again later." }, 429, matchedOrigin);
    }

    return jsonResponse({ success: true, duplicate: false }, 201, matchedOrigin);
  } catch (err) {
    console.error("[website-lead-intake] Unhandled error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, error: "Internal server error." }, 500, null);
  }
});
