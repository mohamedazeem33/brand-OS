// Supabase Edge Function: website-admin
// Admin-only management API for the database-backed Website Integrations registry.
// JWT-protected (`verify_jwt: true`); verifies active CRM admin role server-side on every call.

import { createClient } from "npm:@supabase/supabase-js@2.45.6";
import {
  generatePublicSiteKey,
  UUID_REGEX,
  validateWebsiteAdminInput,
} from "./helpers.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number) {
  return json({ success: false, error: message }, status);
}

function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function requireAdmin(
  supabase: ReturnType<typeof adminClient>,
  jwt: string | null,
) {
  if (!jwt) return null;
  const { data: userData, error: userErr } = await supabase.auth.getUser(jwt);
  if (userErr || !userData?.user) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (!profile || profile.role !== "admin" || !profile.is_active) return null;
  return profile;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    const jwt = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    const supabase = adminClient();

    const caller = await requireAdmin(supabase, jwt);
    if (!caller) {
      return errorResponse("Admin authorization required.", 403);
    }

    if (req.method === "GET") {
      const { data, error } = await supabase
        .from("website_integrations")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) {
        console.error("[website-admin] List failed:", error.message);
        return errorResponse("Failed to load website integrations.", 500);
      }
      return json({ success: true, websites: data ?? [] }, 200);
    }

    if (req.method !== "POST" && req.method !== "PATCH") {
      return errorResponse("Method not allowed.", 405);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid");
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return errorResponse("Invalid JSON request body.", 400);
    }

    const action = typeof body.action === "string" ? body.action.trim() : "";

    // 1. List
    if (action === "list") {
      const { data, error } = await supabase
        .from("website_integrations")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) {
        console.error("[website-admin] List failed:", error.message);
        return errorResponse("Failed to load website integrations.", 500);
      }
      return json({ success: true, websites: data ?? [] }, 200);
    }

    // 2. Create website
    if (action === "create") {
      const validated = validateWebsiteAdminInput(body);
      if (!validated.ok) {
        return errorResponse(validated.error, 400);
      }

      const siteKey = generatePublicSiteKey();
      const { data: created, error } = await supabase
        .from("website_integrations")
        .insert({
          name: validated.data.name,
          site_key: siteKey,
          primary_origin: validated.data.primary_origin,
          allowed_origins: validated.data.allowed_origins,
          default_specialization: validated.data.default_specialization,
          description: validated.data.description,
          is_active: validated.data.is_active,
          created_by: caller.id,
          updated_by: caller.id,
        })
        .select("*")
        .single();

      if (error) {
        if (error.code === "23505") {
          return errorResponse(
            "A website with this name or domain + specialization already exists.",
            409,
          );
        }
        console.error("[website-admin] Create failed:", error.message);
        return errorResponse("Failed to register website.", 500);
      }

      return json({ success: true, website: created }, 201);
    }

    // 3. Update website (site_key stays immutable)
    if (action === "update") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!UUID_REGEX.test(id)) {
        return errorResponse("Valid website id is required.", 400);
      }

      const validated = validateWebsiteAdminInput(body);
      if (!validated.ok) {
        return errorResponse(validated.error, 400);
      }

      const { data: updated, error } = await supabase
        .from("website_integrations")
        .update({
          name: validated.data.name,
          primary_origin: validated.data.primary_origin,
          allowed_origins: validated.data.allowed_origins,
          default_specialization: validated.data.default_specialization,
          description: validated.data.description,
          is_active: validated.data.is_active,
          updated_by: caller.id,
        })
        .eq("id", id)
        .select("*")
        .maybeSingle();

      if (error) {
        if (error.code === "23505") {
          return errorResponse(
            "Another website with this name or domain + specialization already exists.",
            409,
          );
        }
        console.error("[website-admin] Update failed:", error.message);
        return errorResponse("Failed to update website.", 500);
      }
      if (!updated) {
        return errorResponse("Website not found.", 404);
      }

      return json({ success: true, website: updated }, 200);
    }

    // 4. Activate / Deactivate website
    if (action === "toggle_active") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!UUID_REGEX.test(id)) {
        return errorResponse("Valid website id is required.", 400);
      }
      if (typeof body.is_active !== "boolean") {
        return errorResponse("Boolean is_active value is required.", 400);
      }

      const { data: updated, error } = await supabase
        .from("website_integrations")
        .update({
          is_active: body.is_active,
          updated_by: caller.id,
        })
        .eq("id", id)
        .select("*")
        .maybeSingle();

      if (error) {
        console.error("[website-admin] Toggle active failed:", error.message);
        return errorResponse("Failed to update website status.", 500);
      }
      if (!updated) {
        return errorResponse("Website not found.", 404);
      }

      return json({ success: true, website: updated }, 200);
    }

    return errorResponse("Unsupported action.", 400);
  } catch (err) {
    console.error("[website-admin] Unhandled error:", err instanceof Error ? err.message : String(err));
    return errorResponse("Internal server error.", 500);
  }
});
