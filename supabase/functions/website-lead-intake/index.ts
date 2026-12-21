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
  MAX_BODY_BYTES,
  parseOriginAllowlist,
  parseSitesRegistry,
  resolveIdempotencyKey,
  secureCompare,
  sha256Hex,
  validateWebsiteLeadPayload,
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

Deno.serve(async (req: Request) => {
  const originHeader = req.headers.get("origin");
  const registry = parseSitesRegistry(Deno.env.get("WEBSITE_LEAD_SITES_JSON"));
  const globalAllowlist = parseOriginAllowlist(Deno.env.get("WEBSITE_LEAD_ALLOWED_ORIGINS"));

  // 1. CORS Preflight
  if (req.method === "OPTIONS") {
    const matchedOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
    if (!matchedOrigin) {
      return new Response(null, { status: 403, headers: buildCorsHeaders(null) });
    }
    return new Response(null, { status: 204, headers: buildCorsHeaders(matchedOrigin) });
  }

  if (req.method !== "POST") {
    const matchedOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
    return jsonResponse({ success: false, error: "Method not allowed." }, 405, matchedOrigin);
  }

  // Fail closed if site registry is unconfigured
  if (!registry) {
    console.error("[website-lead-intake] CRITICAL: WEBSITE_LEAD_SITES_JSON is not configured or invalid.");
    return jsonResponse({ success: false, error: "Service temporarily unavailable." }, 500, null);
  }

  try {
    // 2. Enforce body size limit before JSON parsing
    const rawBody = await req.text();
    if (!rawBody || !rawBody.trim()) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
      return jsonResponse({ success: false, error: "Empty request body." }, 400, preOrigin);
    }
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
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
      const preOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
      return jsonResponse({ success: false, error: "Invalid JSON payload." }, 400, preOrigin);
    }

    // 3. Verify site_key and strict Origin allowlist (or server secret) BEFORE field validation
    const rawSiteKey =
      (typeof payload.site_key === "string" ? payload.site_key.trim() : "") ||
      (req.headers.get("x-site-key")?.trim() || "");
    const siteConfig = rawSiteKey ? registry[rawSiteKey] : undefined;
    if (!siteConfig || siteConfig.active === false) {
      const preOrigin = isOriginAllowedAny(originHeader, registry, globalAllowlist);
      return jsonResponse({ success: false, error: "Unregistered or inactive site_key." }, 403, preOrigin);
    }

    const serverSecret = Deno.env.get("WEBSITE_LEAD_SERVER_SECRET")?.trim();
    const providedSecret = req.headers.get("x-website-secret")?.trim() || null;
    const hasValidServerSecret = Boolean(
      serverSecret && providedSecret && secureCompare(providedSecret, serverSecret),
    );

    let matchedOrigin: string | null = null;
    if (originHeader) {
      matchedOrigin = isOriginAllowedForSite(originHeader, siteConfig, globalAllowlist);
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

    const supabase = adminClient();

    // 6. Durable Rate Limiting (per hashed IP + per site/phone)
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

    const phoneHash = await sha256Hex(`phone:${leadData.siteKey}:${leadData.normalizedPhone}`);
    const { data: phoneAllowed, error: phoneRlErr } = await supabase.rpc(
      "check_website_lead_rate_limit",
      {
        p_bucket_key: `phone:${phoneHash.slice(0, 32)}`,
        p_window_seconds: RATE_LIMIT_PHONE_WINDOW_SECONDS,
        p_max_requests: RATE_LIMIT_PHONE_MAX_REQUESTS,
      },
    );

    if (phoneRlErr) {
      console.error("[website-lead-intake] Phone rate-limit check failed:", phoneRlErr.message);
      return jsonResponse({ success: false, error: "Could not process request. Please try again." }, 500, matchedOrigin);
    }
    if (phoneAllowed === false) {
      return jsonResponse({ success: false, error: "Too many submissions for this phone number. Please try again later." }, 429, matchedOrigin);
    }

    // 7. Idempotency key pre-check (avoids consuming round-robin slot on duplicate retry)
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

    // 8. Reuse existing specialization-based round-robin assignment
    let assignedTo: string | null = null;
    const rpcArgs = leadData.specialization
      ? { p_specialization: leadData.specialization }
      : undefined;
    const { data: nextSalesId, error: rpcError } = rpcArgs
      ? await supabase.rpc("assign_next_salesperson", rpcArgs)
      : await supabase.rpc("assign_next_salesperson");

    if (rpcError) {
      console.error("[website-lead-intake] assign_next_salesperson warning:", rpcError.message);
    } else if (nextSalesId) {
      assignedTo = nextSalesId;
    }

    // 9. Resolve active admin profile as system lead creator
    const { data: adminProfile, error: adminErr } = await supabase
      .from("profiles")
      .select("id")
      .eq("role", "admin")
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (adminErr || !adminProfile?.id) {
      console.error("[website-lead-intake] Active admin creator lookup failed:", adminErr?.message || "none found");
      return jsonResponse({ success: false, error: "Could not process request. Please try again." }, 500, matchedOrigin);
    }

    // 10. Insert Website lead (preserving Meta fields as NULL)
    const { data: createdLead, error: insertError } = await supabase
      .from("leads")
      .insert({
        name: leadData.name,
        phone: leadData.phone,
        email: leadData.email,
        source: "Website",
        service: leadData.service,
        status: "new",
        notes: "",
        meta_lead_id: null,
        meta_form_responses: null,
        idempotency_key: idempotencyKey,
        website_metadata: leadData.websiteMetadata,
        received_at: new Date().toISOString(),
        assigned_to: assignedTo,
        created_by: adminProfile.id,
      })
      .select("id")
      .maybeSingle();

    if (insertError) {
      if (insertError.code === "23505") {
        // Concurrent duplicate request — return minimal idempotent success without exposing PII
        return jsonResponse({ success: true, duplicate: true }, 200, matchedOrigin);
      }
      console.error("[website-lead-intake] Lead insert failed:", insertError.message);
      return jsonResponse({ success: false, error: "Could not submit enquiry. Please try again." }, 500, matchedOrigin);
    }

    // 11. Save optional visitor message as an initial timestamped lead note
    if (createdLead?.id && leadData.message) {
      const { error: noteError } = await supabase
        .from("lead_notes")
        .insert({
          lead_id: createdLead.id,
          author_id: adminProfile.id,
          content: `[Website Enquiry] ${leadData.message}`,
        });
      if (noteError) {
        console.error("[website-lead-intake] Initial note insert warning:", noteError.message);
      }
    }

    return jsonResponse({ success: true, duplicate: false }, 201, matchedOrigin);
  } catch (err) {
    console.error("[website-lead-intake] Unhandled error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ success: false, error: "Internal server error." }, 500, null);
  }
});
