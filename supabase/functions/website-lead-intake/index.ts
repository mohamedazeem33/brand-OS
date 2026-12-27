// Supabase Edge Function: website-lead-intake
// Reusable Website / Landing Page Enquiry Intake Endpoint
// - Completely independent from meta-lead-webhook (zero Meta behavior altered)
// - Supports BOTH CORS simple requests (Content-Type: text/plain + payload.submission_id)
//   AND legacy requests (Content-Type: application/json + Idempotency-Key header)
// - Executes ALL DB checks/writes in ONE atomic RPC: public.submit_website_lead_atomic(...)
//   (live site_key/is_active -> strict Origin allowlist -> IP RL -> idempotency lock ->
//    phone RL -> authoritative specialization routing -> lead & note creation)
// - Zero PII leaked in responses; execution remains strictly fail-closed

import { createClient } from "npm:@supabase/supabase-js@2.45.6";
import {
  isHoneypotTriggered,
  MAX_BODY_BYTES,
  normalizeOrigin,
  resolveIdempotencyKey,
  secureCompare,
  sha256Hex,
  validateWebsiteLeadPayload,
  type WebsiteSitesRegistry,
} from "./helpers.ts";

const RATE_LIMIT_IP_WINDOW_SECONDS = 60;
const RATE_LIMIT_IP_MAX_REQUESTS = 5;
const RATE_LIMIT_PHONE_WINDOW_SECONDS = 3600;
const RATE_LIMIT_PHONE_MAX_REQUESTS = 3;

function buildCorsHeaders(
  allowedOrigin: string | null,
  isPreflight = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, x-site-key, x-website-secret",
    "Vary": "Origin",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
  }
  if (isPreflight && allowedOrigin) {
    headers["Access-Control-Max-Age"] = "86400";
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

let cachedSupabaseClient: ReturnType<typeof createClient> | null = null;

function adminClient() {
  if (cachedSupabaseClient) return cachedSupabaseClient;
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }
  cachedSupabaseClient = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return cachedSupabaseClient;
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
 * Checks whether an exact origin is registered on at least one active website
 * in `public.website_integrations` (used for legacy CORS OPTIONS preflight only).
 */
async function isOriginActiveInDb(
  supabase: ReturnType<typeof adminClient>,
  normalizedOrigin: string,
): Promise<{ ok: true; allowed: boolean } | { ok: false }> {
  const { data, error } = await supabase
    .from("website_integrations")
    .select("id")
    .eq("is_active", true)
    .contains("allowed_origins", [normalizedOrigin])
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("[website-lead-intake] Failed to check preflight origin:", error.message);
    return { ok: false };
  }
  return { ok: true, allowed: Boolean(data) };
}

Deno.serve(async (req: Request) => {
  const originHeader = req.headers.get("origin");

  let supabase: ReturnType<typeof adminClient>;
  try {
    supabase = adminClient();
  } catch (err) {
    console.error("[website-lead-intake] CRITICAL:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, error: "Service temporarily unavailable." }, 500, null);
  }

  // 1. CORS Preflight — preserved for backward compatibility with application/json clients
  if (req.method === "OPTIONS") {
    const normalizedOrigin = normalizeOrigin(originHeader);
    if (!normalizedOrigin) {
      return new Response(null, { status: 403, headers: buildCorsHeaders(null, true) });
    }
    const check = await isOriginActiveInDb(supabase, normalizedOrigin);
    if (!check.ok) {
      return jsonResponse({ success: false, error: "Service temporarily unavailable." }, 500, null);
    }
    if (!check.allowed) {
      return new Response(null, { status: 403, headers: buildCorsHeaders(null, true) });
    }
    return new Response(null, { status: 204, headers: buildCorsHeaders(normalizedOrigin, true) });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed." }, 405, null);
  }

  try {
    // 2. Enforce body size limit and parse JSON regardless of Content-Type
    //    (supports both text/plain CORS simple requests and application/json legacy requests).
    const rawBody = await req.text();
    if (!rawBody || !rawBody.trim()) {
      return jsonResponse({ success: false, error: "Empty request body." }, 400, null);
    }
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return jsonResponse({ success: false, error: "Request payload too large." }, 413, null);
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not-object");
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse({ success: false, error: "Invalid JSON payload." }, 400, null);
    }

    // 3. Silent Honeypot drop BEFORE any DB call (bots get zero DB quota or validation feedback)
    if (isHoneypotTriggered(payload)) {
      return jsonResponse({ success: true }, 200, null);
    }

    // 4. Pre-validate payload fields locally BEFORE touching the database.
    //    site_key activity, allowed_origins, and authoritative default_specialization are
    //    enforced live inside public.submit_website_lead_atomic(...).
    const rawSiteKey =
      (typeof payload.site_key === "string" ? payload.site_key.trim() : "") ||
      (req.headers.get("x-site-key")?.trim() || "");
    if (!rawSiteKey) {
      return jsonResponse({ success: false, error: "Unregistered or inactive site_key." }, 403, null);
    }

    const provisionalRegistry: WebsiteSitesRegistry = {
      [rawSiteKey]: { allowed_origins: [], active: true },
    };

    const validation = validateWebsiteLeadPayload(
      payload,
      req.headers.get("x-site-key"),
      req.headers.get("idempotency-key"),
      provisionalRegistry,
    );

    if (!validation.ok) {
      return jsonResponse({ success: false, error: validation.error }, validation.status, null);
    }

    const leadData = validation.data;

    // 5. Verify optional server secret and normalize Origin header
    const serverSecret = Deno.env.get("WEBSITE_LEAD_SERVER_SECRET")?.trim();
    const providedSecret = req.headers.get("x-website-secret")?.trim() || null;
    const hasValidServerSecret = Boolean(
      serverSecret && providedSecret && secureCompare(providedSecret, serverSecret),
    );
    const normalizedOrigin = normalizeOrigin(originHeader);
    if (!normalizedOrigin && !hasValidServerSecret) {
      return jsonResponse(
        { success: false, error: originHeader ? "Origin not allowed for this site." : "Forbidden." },
        403,
        null,
      );
    }

    // 6. Compute hashes and idempotency key locally in parallel (sub-millisecond)
    const [ipHash, idempotencyKey, phoneHash] = await Promise.all([
      sha256Hex(`ip:${extractClientIp(req)}`),
      resolveIdempotencyKey(leadData),
      sha256Hex(`phone:${leadData.siteKey}:${leadData.normalizedPhone}`),
    ]);

    // 7. Single atomic DB round-trip:
    //    live site_key/is_active -> strict Origin check -> IP RL -> idempotency lock + EXISTS ->
    //    phone RL -> authoritative specialization routing -> lead & note creation.
    const { data: rows, error: rpcError } = await supabase.rpc(
      "submit_website_lead_atomic",
      {
        p_site_key: leadData.siteKey,
        p_origin: normalizedOrigin,
        p_has_valid_server_secret: hasValidServerSecret,
        p_idempotency_key: idempotencyKey,
        p_name: leadData.name,
        p_phone: leadData.phone,
        p_email: leadData.email,
        p_service: leadData.service,
        p_fallback_specialization: leadData.specialization,
        p_website_metadata: leadData.websiteMetadata,
        p_initial_note: leadData.message || null,
        p_ip_bucket_key: `ip:${ipHash.slice(0, 32)}`,
        p_ip_window_seconds: RATE_LIMIT_IP_WINDOW_SECONDS,
        p_ip_max_requests: RATE_LIMIT_IP_MAX_REQUESTS,
        p_phone_bucket_key: `phone:${phoneHash.slice(0, 32)}`,
        p_phone_window_seconds: RATE_LIMIT_PHONE_WINDOW_SECONDS,
        p_phone_max_requests: RATE_LIMIT_PHONE_MAX_REQUESTS,
      },
    );

    if (rpcError) {
      console.error("[website-lead-intake] Atomic submit failed:", rpcError.message);
      return jsonResponse({ success: false, error: "Could not submit enquiry. Please try again." }, 500, null);
    }

    const resultRow = Array.isArray(rows) ? rows[0] : rows;
    const outcome = resultRow?.outcome as string | undefined;
    const matchedOrigin = (resultRow?.allowed_origin as string | null) ?? null;

    if (outcome === "unregistered_site") {
      return jsonResponse({ success: false, error: "Unregistered or inactive site_key." }, 403, null);
    }
    if (outcome === "origin_forbidden") {
      return jsonResponse({ success: false, error: "Origin not allowed for this site." }, 403, null);
    }
    if (outcome === "ip_rate_limited") {
      return jsonResponse({ success: false, error: "Too many requests. Please try again later." }, 429, matchedOrigin);
    }
    if (outcome === "duplicate") {
      return jsonResponse({ success: true, duplicate: true }, 200, matchedOrigin);
    }
    if (outcome === "phone_rate_limited") {
      return jsonResponse(
        { success: false, error: "Too many submissions for this phone number. Please try again later." },
        429,
        matchedOrigin,
      );
    }
    if (outcome === "created") {
      return jsonResponse({ success: true, duplicate: false }, 201, matchedOrigin);
    }

    console.error("[website-lead-intake] Unexpected RPC outcome:", outcome);
    return jsonResponse({ success: false, error: "Could not submit enquiry. Please try again." }, 500, null);
  } catch (err) {
    console.error("[website-lead-intake] Unhandled error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, error: "Internal server error." }, 500, null);
  }
});
