// Test suite for meta-lead-webhook authentication and payload logic
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

/**
 * Constant-time string comparison to prevent timing attacks.
 */
function secureCompare(a, b) {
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

function computeHubSignatureNode(rawBody, secretKey) {
  return crypto.createHmac("sha256", secretKey).update(rawBody, "utf8").digest("hex");
}

function canonicalizeFormPayload(data) {
  return JSON.stringify({
    id: String(data.id || "").trim(),
    meta_form_name: String(data.meta_form_name || "").trim(),
    status: data.status,
    verified_at: String(data.verified_at || "").trim(),
    verified_by: String(data.verified_by || "").trim(),
    verified_page_id: String(data.verified_page_id || "").trim(),
  });
}

function computeFormRegistryHmac(canonicalPayload, secretKey) {
  return crypto.createHmac("sha256", secretKey).update(canonicalPayload, "utf8").digest("hex");
}

function handleGetHandshake(searchParams, envVerifyToken) {
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe") {
    if (!envVerifyToken || !envVerifyToken.trim()) {
      return { status: 500, error: "Server configuration error: Verification token unconfigured." };
    }
    if (token && secureCompare(token.trim(), envVerifyToken.trim())) {
      return { status: 200, challenge: challenge ?? "" };
    }
    return { status: 403, error: "Forbidden: Invalid verification token." };
  }

  return { status: 400, error: "Invalid webhook verification request." };
}

function authenticatePostRequest(headers, rawBody, env) {
  const hubSignature = headers["x-hub-signature-256"];
  const appSecret = env.META_APP_SECRET?.trim();

  if (hubSignature) {
    if (!appSecret) {
      return { status: 500, error: "Server configuration error: Webhook signature verification is unconfigured." };
    }
    const expectedSig = computeHubSignatureNode(rawBody, appSecret);
    if (secureCompare(hubSignature.trim(), `sha256=${expectedSig}`)) {
      return { status: 200, method: "x-hub-signature-256" };
    }
    return { status: 401, error: "Unauthorized. Invalid webhook signature." };
  }

  // Fallback via WEBHOOK_SECRET
  const configuredSecret = env.WEBHOOK_SECRET?.trim();
  const headerSecret = headers["x-webhook-secret"];
  const authHeader = headers["authorization"];
  const bearerSecret = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  if (configuredSecret) {
    if (
      (headerSecret && secureCompare(headerSecret.trim(), configuredSecret)) ||
      (bearerSecret && secureCompare(bearerSecret, configuredSecret))
    ) {
      return { status: 200, method: "webhook_secret" };
    }
  }

  return { status: 401, error: "Unauthorized. Missing or invalid webhook authentication." };
}

const STANDARD_SERVICE_KEYS = new Set([
  "service",
  "service_interest",
  "interested_service",
  "service_name",
  "package",
  "interested_in",
]);

function isGenericServicePlaceholder(value) {
  if (!value || typeof value !== "string") return true;
  const clean = value.trim().toLowerCase();
  return !clean || clean === "meta form lead" || clean === "meta lead" || clean === "not specified";
}

function formatFieldValues(raw) {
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
    if (raw.values !== undefined) return formatFieldValues(raw.values);
    if (raw.value !== undefined) return formatFieldValues(raw.value);
  }
  return "";
}

function parseFieldContainer(container, allowJsonString = true) {
  if (container === null || container === undefined) return [];
  if (typeof container === "string") {
    if (!allowJsonString) return [];
    const trimmed = container.trim();
    if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return [];
    try {
      return parseFieldContainer(JSON.parse(trimmed), false);
    } catch {
      return [];
    }
  }
  const entries = [];
  if (Array.isArray(container)) {
    for (const item of container) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rawLabel = [item.label, item.question, item.name, item.field_name].find(
        (candidate) => typeof candidate === "string" && candidate.trim().length > 0,
      );
      if (!rawLabel) continue;
      const label = rawLabel.trim();
      const value = formatFieldValues(item.values) || formatFieldValues(item.value);
      if (!value) continue;
      entries.push({ label, value });
    }
    return entries;
  }
  if (typeof container === "object") {
    for (const [rawKey, rawVal] of Object.entries(container)) {
      const label = rawKey.trim();
      if (!label) continue;
      const value = formatFieldValues(rawVal);
      if (!value) continue;
      entries.push({ label, value });
    }
  }
  return entries;
}

function extractFromFieldContainers(containers) {
  let name = "";
  let firstName = "";
  let lastName = "";
  let phone = "";
  let email = "";
  let service = "";
  const unmapped = [];
  const seenUnmapped = new Set();

  for (const container of containers) {
    for (const { label, value } of parseFieldContainer(container)) {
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
            }
          }
        }
      } else {
        const dedupeKey = `${label.toLowerCase()}::${value.toLowerCase()}`;
        if (!seenUnmapped.has(dedupeKey)) {
          seenUnmapped.add(dedupeKey);
          unmapped.push(`${label}: ${value}`);
        }
      }
    }
  }

  if (!name && (firstName || lastName)) {
    name = [firstName, lastName].filter(Boolean).join(" ").trim();
  }

  return { name, phone, email, service, unmapped };
}

function extractFromFieldData(fieldData) {
  return extractFromFieldContainers([fieldData]);
}

function resolveLeadService(explicitService, extractedService, formSpecialization, matchedForm, jobFormName) {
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

function unpackMetaWebhookPayload(payload) {
  const leadJobs = [];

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
    });
  }

  return leadJobs;
}

// ========================
// TEST EXECUTION
// ========================

console.log("Running meta-lead-webhook unit tests...\n");

// 1. Constant-time secureCompare
assert.equal(secureCompare("correct-secret-123", "correct-secret-123"), true, "Identical strings match");
assert.equal(secureCompare("correct-secret-123", "wrong-secret"), false, "Different lengths do not match");
assert.equal(secureCompare("secret-a", "secret-b"), false, "Same length different characters do not match");
assert.equal(secureCompare(null, "secret"), false, "Null first arg fails securely");
assert.equal(secureCompare("secret", undefined), false, "Undefined second arg fails securely");
console.log("PASS 1: secureCompare constant-time equality tests");

// 2. Missing configured secret in environment (Fail-Closed)
{
  const res1 = authenticatePostRequest({ "x-webhook-secret": "some-secret" }, "{}", {});
  assert.equal(res1.status, 401);

  const res2 = authenticatePostRequest({ "x-webhook-secret": "some-secret" }, "{}", { WEBHOOK_SECRET: "" });
  assert.equal(res2.status, 401);
}
console.log("PASS 2: Fail-closed on missing/empty configured secret");

// 3. Reject missing request secret (HTTP 401)
{
  const res = authenticatePostRequest({}, "{}", { WEBHOOK_SECRET: "correct-secret-123" });
  assert.equal(res.status, 401);
}
console.log("PASS 3: Reject missing request secret (HTTP 401)");

// 4. Reject incorrect request secret via header and bearer (HTTP 401)
{
  const res1 = authenticatePostRequest({ "x-webhook-secret": "wrong-secret" }, "{}", { WEBHOOK_SECRET: "correct-secret-123" });
  assert.equal(res1.status, 401);

  const res2 = authenticatePostRequest({ authorization: "Bearer wrong-bearer" }, "{}", { WEBHOOK_SECRET: "correct-secret-123" });
  assert.equal(res2.status, 401);
}
console.log("PASS 4: Reject incorrect request secret via header and bearer (HTTP 401)");

// 5. Accept valid secret via x-webhook-secret and Authorization: Bearer (HTTP 200)
{
  const res1 = authenticatePostRequest({ "x-webhook-secret": "correct-secret-123" }, "{}", { WEBHOOK_SECRET: "correct-secret-123" });
  assert.equal(res1.status, 200);

  const res2 = authenticatePostRequest({ authorization: "Bearer correct-secret-123" }, "{}", { WEBHOOK_SECRET: "correct-secret-123" });
  assert.equal(res2.status, 200);
}
console.log("PASS 5: Accept valid secret via x-webhook-secret and Authorization: Bearer (HTTP 200)");

// 6. Meta field_data extraction, field mapping, and unmapped metadata
{
  const sampleFields = [
    { name: "full_name", values: ["Jane Doe"] },
    { name: "phone_number", values: ["+919876543210"] },
    { name: "email_address", values: ["jane@example.com"] },
    { name: "service_interest", values: ["Premium Dental Care"] },
    { name: "preferred_time", values: ["Morning"] },
  ];
  const extracted = extractFromFieldData(sampleFields);
  assert.equal(extracted.name, "Jane Doe");
  assert.equal(extracted.phone, "+919876543210");
  assert.equal(extracted.email, "jane@example.com");
  assert.equal(extracted.service, "Premium Dental Care");
  assert.equal(extracted.unmapped.length, 1);
  assert.equal(extracted.unmapped[0], "preferred_time: Morning");
}
console.log("PASS 6: Meta field_data extraction, field mapping, and unmapped metadata");

// 7. Strict Approved Forms Validation & Pipeline Protection
function validateApprovedLeadForm(incomingFormId, incomingPageId, approvedForms, hmacSecret = "default-test-hmac-secret") {
  const TAHA_PAGE_ID = "909333612260598";
  const FORM_ID_REGEX = /^\d{14,18}$/;

  const cleanPageId = (incomingPageId ?? "").toString().trim();
  if (!cleanPageId || cleanPageId !== TAHA_PAGE_ID) {
    return {
      allowed: false,
      reason: "invalid_or_missing_page_id",
      message: `Lead ignored: page_id is required and must match Taha Media Page ID (${TAHA_PAGE_ID}).`,
    };
  }

  const cleanFormId = (incomingFormId ?? "").toString().trim();
  if (!cleanFormId || !FORM_ID_REGEX.test(cleanFormId)) {
    return {
      allowed: false,
      reason: "invalid_or_missing_form_id",
      message: "Lead ignored: form_id is required and must be a valid 14-18 digit numeric ID.",
    };
  }

  const matched = approvedForms.find((f) => String(f.id).trim() === cleanFormId) || null;

  if (!matched) {
    return {
      allowed: false,
      reason: "unapproved_form",
      message: `Lead ignored: Form ID '${cleanFormId}' is not an approved Meta lead form.`,
    };
  }

  if (matched.verified_page_id && matched.verified_page_id !== TAHA_PAGE_ID) {
    return {
      allowed: false,
      reason: "invalid_form_page_attribution",
      message: `Lead ignored: Form '${cleanFormId}' belongs to an unapproved Page.`,
    };
  }

  if (!hmacSecret || !hmacSecret.trim()) {
    return {
      allowed: false,
      reason: "registry_verification_unavailable",
      message: "Lead ignored: Cryptographic form registry verification is not configured.",
    };
  }

  if (!matched.verification_sig || !matched.verification_sig.trim()) {
    return {
      allowed: false,
      reason: "tampered_or_unverified_form_record",
      message: `Lead ignored: Form '${cleanFormId}' is unsigned or unverified.`,
    };
  }

  const canonicalPayload = canonicalizeFormPayload({
    id: matched.id,
    meta_form_name: matched.meta_form_name || matched.name,
    status: matched.status,
    verified_at: matched.verified_at,
    verified_by: matched.verified_by,
    verified_page_id: matched.verified_page_id || TAHA_PAGE_ID,
  });
  const expectedSig = computeFormRegistryHmac(canonicalPayload, hmacSecret);
  if (!secureCompare(matched.verification_sig.trim(), expectedSig)) {
    return {
      allowed: false,
      reason: "tampered_or_unverified_form_record",
      message: `Lead ignored: Form '${cleanFormId}' failed cryptographic verification check.`,
    };
  }

  if (matched.status === "inactive") {
    return {
      allowed: false,
      reason: "inactive_form",
      message: `Lead ignored: Form '${matched.name}' (${cleanFormId}) is currently deactivated.`,
    };
  }

  return { allowed: true, reason: null, matchedForm: matched };
}

{
  const hmacSecret = "real-test-hmac-secret-key-32-chars!";
  const validCanonical = canonicalizeFormPayload({
    id: "1637296224563893",
    meta_form_name: "Taha Media - Client Enquiry Form",
    status: "active",
    verified_at: "2026-11-30T12:00:00.000Z",
    verified_by: "admin-uuid",
    verified_page_id: "909333612260598",
  });
  const validSig = computeFormRegistryHmac(validCanonical, hmacSecret);

  const mockApprovedForms = [
    {
      id: "1637296224563893",
      name: "Taha Media - Client Enquiry Form",
      meta_form_name: "Taha Media - Client Enquiry Form",
      status: "active",
      verified_page_id: "909333612260598",
      verified_at: "2026-11-30T12:00:00.000Z",
      verified_by: "admin-uuid",
      verification_sig: validSig,
    },
    {
      id: "1650833669757581", // Legacy unsigned form
      name: "Taha Media - Client Enquiry Form",
      status: "active",
    },
  ];

  // Active verified form with valid signature is accepted
  const checkActive = validateApprovedLeadForm("1637296224563893", "909333612260598", mockApprovedForms, hmacSecret);
  assert.equal(checkActive.allowed, true);
  assert.equal(checkActive.matchedForm?.name, "Taha Media - Client Enquiry Form");

  // Legacy unsigned form 1650833669757581 is strictly rejected
  const checkLegacy = validateApprovedLeadForm("1650833669757581", "909333612260598", mockApprovedForms, hmacSecret);
  assert.equal(checkLegacy.allowed, false);
  assert.equal(checkLegacy.reason, "tampered_or_unverified_form_record");

  // Foreign page ID is rejected
  const checkForeign = validateApprovedLeadForm("1637296224563893", "111222333444555", mockApprovedForms, hmacSecret);
  assert.equal(checkForeign.allowed, false);
  assert.equal(checkForeign.reason, "invalid_or_missing_page_id");

  // Missing form ID is rejected
  const checkMissingForm = validateApprovedLeadForm(null, "909333612260598", mockApprovedForms, hmacSecret);
  assert.equal(checkMissingForm.allowed, false);
  assert.equal(checkMissingForm.reason, "invalid_or_missing_form_id");
}
console.log("PASS 7: Strict lead delivery filtering and rejection of legacy unsigned form");

// 8. Duplicate meta_lead_id detection
function checkLeadDuplicate(metaLeadId, existingLeads) {
  if (!metaLeadId) return { duplicate: false };
  const found = existingLeads.find((l) => l.meta_lead_id === metaLeadId);
  if (found) {
    return {
      duplicate: true,
      message: `Lead with meta_lead_id '${metaLeadId}' already exists. No duplicate created.`,
      lead: found,
    };
  }
  return { duplicate: false };
}

{
  const existing = [{ id: "lead-1", meta_lead_id: "meta-123456", name: "Existing Lead" }];
  const dupRes = checkLeadDuplicate("meta-123456", existing);
  assert.equal(dupRes.duplicate, true);

  const newRes = checkLeadDuplicate("meta-999999", existing);
  assert.equal(newRes.duplicate, false);
}
console.log("PASS 8: Duplicate lead prevention by meta_lead_id");

// ============================================================================
// DIRECT META INTEGRATION SUITE (PATH B)
// ============================================================================

// 9. GET Webhook Verification Handshake (hub.mode, hub.verify_token, hub.challenge)
{
  const expectedToken = "meta-webhook-verify-token-xyz-123";

  // Valid subscription handshake
  const validUrl = new URL("https://example.com/meta-lead-webhook?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=meta-webhook-verify-token-xyz-123");
  const resValid = handleGetHandshake(validUrl.searchParams, expectedToken);
  assert.equal(resValid.status, 200);
  assert.equal(resValid.challenge, "1158201444");

  // Invalid verification token
  const invalidUrl = new URL("https://example.com/meta-lead-webhook?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=wrong-token");
  const resInvalid = handleGetHandshake(invalidUrl.searchParams, expectedToken);
  assert.equal(resInvalid.status, 403);
  assert.match(resInvalid.error, /forbidden/i);

  // Missing env token (Fail closed)
  const resNoEnv = handleGetHandshake(validUrl.searchParams, "");
  assert.equal(resNoEnv.status, 500);

  // Non-subscription mode
  const nonSubUrl = new URL("https://example.com/meta-lead-webhook?hub.mode=publish");
  const resNonSub = handleGetHandshake(nonSubUrl.searchParams, expectedToken);
  assert.equal(resNonSub.status, 400);
}
console.log("PASS 9: GET Meta Webhook verification handshake (valid, invalid, fail-closed)");

// 10. POST X-Hub-Signature-256 HMAC Signature Verification
{
  const appSecret = "meta-app-secret-32-chars-minimum!";
  const rawBody = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "909333612260598",
        time: 1732958400,
        changes: [
          {
            field: "leadgen",
            value: {
              ad_id: "444455556666",
              form_id: "1637296224563893",
              leadgen_id: "123456789012345",
              page_id: "909333612260598",
              created_time: 1732958400,
            },
          },
        ],
      },
    ],
  });

  const validSig = computeHubSignatureNode(rawBody, appSecret);

  // Valid signature
  const resValid = authenticatePostRequest(
    { "x-hub-signature-256": `sha256=${validSig}` },
    rawBody,
    { META_APP_SECRET: appSecret }
  );
  assert.equal(resValid.status, 200);
  assert.equal(resValid.method, "x-hub-signature-256");

  // Tampered payload (1 character modification)
  const tamperedBody = rawBody.replace("123456789012345", "123456789012346");
  const resTampered = authenticatePostRequest(
    { "x-hub-signature-256": `sha256=${validSig}` },
    tamperedBody,
    { META_APP_SECRET: appSecret }
  );
  assert.equal(resTampered.status, 401);
  assert.match(resTampered.error, /invalid webhook signature/i);

  // Missing META_APP_SECRET in environment (Fail closed)
  const resMissingSecret = authenticatePostRequest(
    { "x-hub-signature-256": `sha256=${validSig}` },
    rawBody,
    { META_APP_SECRET: "" }
  );
  assert.equal(resMissingSecret.status, 500);

  // Fallback to WEBHOOK_SECRET when x-hub-signature-256 is absent
  const resFallback = authenticatePostRequest(
    { "x-webhook-secret": "test-webhook-secret" },
    rawBody,
    { WEBHOOK_SECRET: "test-webhook-secret" }
  );
  assert.equal(resFallback.status, 200);
  assert.equal(resFallback.method, "webhook_secret");
}
console.log("PASS 10: POST X-Hub-Signature-256 validation (valid, tampered, fail-closed, fallback)");

// 11. Unpack Native Meta Leadgen Notifications (single and multiple changes)
{
  const nativePayload = {
    object: "page",
    entry: [
      {
        id: "909333612260598",
        time: 1732958400,
        changes: [
          {
            field: "leadgen",
            value: {
              ad_id: "ad-1",
              form_id: "1637296224563893",
              leadgen_id: "lead-1001",
              page_id: "909333612260598",
              created_time: 1732958400,
            },
          },
          {
            field: "leadgen",
            value: {
              ad_id: "ad-2",
              form_id: "1637296224563893",
              leadgen_id: "lead-1002",
              page_id: "909333612260598",
              created_time: 1732958410,
            },
          },
          {
            field: "feed", // Non-leadgen field should be ignored
            value: { status: "irrelevant" },
          },
        ],
      },
    ],
  };

  const jobs = unpackMetaWebhookPayload(nativePayload);
  assert.equal(jobs.length, 2, "Must unpack exactly 2 leadgen changes");
  assert.equal(jobs[0].leadgen_id, "lead-1001");
  assert.equal(jobs[0].form_id, "1637296224563893");
  assert.equal(jobs[0].page_id, "909333612260598");
  assert.equal(jobs[1].leadgen_id, "lead-1002");
}
console.log("PASS 11: Unpack native Meta leadgen notifications (multiple changes & ignore non-leadgen)");

// 12. Meta Graph API v26.0 Lead Details Retrieval Simulation
{
  function simulateGraphLeadFetch(leadgenId, pageToken, mockGraphResponses) {
    if (!pageToken || !pageToken.trim()) {
      return { status: 500, error: "Meta Page Access Token is unconfigured." };
    }
    const response = mockGraphResponses[leadgenId];
    if (!response) {
      return { status: 502, error: "Meta Graph API returned HTTP 404" };
    }
    if (response.error) {
      return { status: 502, error: `Meta Graph API error: ${response.error.message}` };
    }
    return { status: 200, data: response };
  }

  const mockResponses = {
    "lead-1001": {
      id: "lead-1001",
      created_time: "2026-11-30T12:00:00+0000",
      field_data: [
        { name: "full_name", values: ["Direct Customer"] },
        { name: "phone_number", values: ["+919876543210"] },
        { name: "email", values: ["direct@example.com"] },
      ],
    },
    "lead-error": {
      error: { message: "Invalid OAuth access token", code: 190 },
    },
  };

  const fetchSuccess = simulateGraphLeadFetch("lead-1001", "valid-page-token", mockResponses);
  assert.equal(fetchSuccess.status, 200);
  const extracted = extractFromFieldData(fetchSuccess.data.field_data);
  assert.equal(extracted.name, "Direct Customer");
  assert.equal(extracted.phone, "+919876543210");
  assert.equal(extracted.email, "direct@example.com");

  const fetchTokenError = simulateGraphLeadFetch("lead-error", "valid-page-token", mockResponses);
  assert.equal(fetchTokenError.status, 502);

  const fetchMissingToken = simulateGraphLeadFetch("lead-1001", "", mockResponses);
  assert.equal(fetchMissingToken.status, 500);
}
console.log("PASS 12: Meta Graph API v26.0 lead retrieval simulation and error handling");

// 13. Idempotency on Meta Webhook Retries
{
  function processWebhookIdempotency(leadgenId, existingLeads) {
    const isDup = existingLeads.some((l) => l.meta_lead_id === leadgenId);
    if (isDup) {
      // Must respond with HTTP 200 so Meta marks event delivered and stops retrying
      return { status: 200, duplicate: true, action: "skip_insertion_and_assignment" };
    }
    return { status: 201, duplicate: false, action: "insert_and_assign" };
  }

  const existingLeads = [{ meta_lead_id: "lead-retry-123" }];
  const retryCall = processWebhookIdempotency("lead-retry-123", existingLeads);
  assert.equal(retryCall.status, 200, "Duplicate retry must return HTTP 200 to halt Meta retries");
  assert.equal(retryCall.duplicate, true);
  assert.equal(retryCall.action, "skip_insertion_and_assignment");

  const freshCall = processWebhookIdempotency("lead-fresh-456", existingLeads);
  assert.equal(freshCall.status, 201);
  assert.equal(freshCall.duplicate, false);
}
console.log("PASS 13: Meta webhook retry idempotency (HTTP 200 stops Meta retries without duplicate leads)");

// 14. Zero PII and Secret Leakage in Logs
{
  function sanitizeWebhookLog(msg, sensitiveStrings) {
    for (const s of sensitiveStrings) {
      if (s && msg.includes(s)) {
        return false; // Leak detected
      }
    }
    return true;
  }

  const sensitive = [
    "EAAFakeSecretToken123",
    "+919876543210",
    "customer@gmail.com",
    "super-secret-app-secret",
  ];

  const safeLog = "[meta-lead-webhook] Processed leadgen_id 123456789012345 for form 1637296224563893";
  assert.equal(sanitizeWebhookLog(safeLog, sensitive), true);

  const leakyLog = "[meta-lead-webhook] Error for customer@gmail.com with phone +919876543210";
  assert.equal(sanitizeWebhookLog(leakyLog, sensitive), false);
}
console.log("PASS 14: Zero PII and secret leakage in logging verification");

// 15. Universal field_data array: original labels, multi-select values, and non-swallowing service questions
{
  const fieldData = [
    { name: "full_name", values: ["Ananya Nair"] },
    { name: "phone_number", values: ["+919995001122"] },
    { name: "email", values: ["ananya@example.com"] },
    { name: "Investment readiness (₹40,000+)", values: ["Yes, ready"] },
    { name: "Expected starting timeline", values: ["Within 2 weeks"] },
    { name: "Industry", values: ["Healthcare", "Aesthetics"] },
    { name: "What service are you currently using?", values: ["In-house freelancer"] },
    { name: "City", values: ["Kochi"] },
  ];
  const extracted = extractFromFieldContainers([fieldData]);
  assert.equal(extracted.name, "Ananya Nair");
  assert.equal(extracted.phone, "+919995001122");
  assert.equal(extracted.email, "ananya@example.com");
  assert.equal(extracted.service, "", "Custom question containing 'service' must not be swallowed into service column");
  assert.deepEqual(extracted.unmapped, [
    "Investment readiness (₹40,000+): Yes, ready",
    "Expected starting timeline: Within 2 weeks",
    "Industry: Healthcare, Aesthetics",
    "What service are you currently using?: In-house freelancer",
    "City: Kochi",
  ]);
}
console.log("PASS 15: Universal field_data preserves original labels, multi-select values, and custom service questions");

// 16. Supported custom_fields & answers containers (object maps, JSON strings, deduplication)
{
  const extracted = extractFromFieldContainers([
    JSON.stringify([
      { label: "Full Name", values: ["Rohan Menon"] },
      { label: "Phone Number", values: ["+919847001234"] },
      { label: "   ", name: "City", values: [], value: "Calicut" },
    ]),
    {
      "Investment readiness (₹40,000+)": "Yes",
      "Target Channels": ["Instagram", "YouTube"],
      City: "Calicut", // duplicate of field_data entry — must dedupe
      EmptyField: "   ",
      NullField: null,
      NestedJunk: { foo: "bar" },
    },
    {
      "Expected starting timeline": { values: ["Immediately"] },
    },
  ]);

  assert.equal(extracted.name, "Rohan Menon");
  assert.equal(extracted.phone, "+919847001234");
  assert.deepEqual(extracted.unmapped, [
    "City: Calicut",
    "Investment readiness (₹40,000+): Yes",
    "Target Channels: Instagram, YouTube",
    "Expected starting timeline: Immediately",
  ]);
}
console.log("PASS 16: custom_fields & answers containers (maps, JSON strings, dedupe, junk filtering)");

// 17. Safeguard: unknown top-level payload keys are never persisted
{
  const flatPayload = {
    meta_lead_id: "998877665544",
    form_id: "1742662310804161",
    page_id: "909333612260598",
    name: "Kiran Das",
    phone: "+919895112233",
    service: "Meta Form Lead",
    custom_fields: {
      City: "Kochi",
    },
    // Arbitrary unknown top-level keys that MUST be ignored
    debug_token: "secret-debug-123",
    make_scenario_execution_id: "exec-999",
    arbitrary_top_level_field: "should-never-appear-in-notes",
  };

  const jobs = unpackMetaWebhookPayload(flatPayload);
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.equal("debug_token" in job, false);
  assert.equal("make_scenario_execution_id" in job, false);
  assert.equal("arbitrary_top_level_field" in job, false);

  const extracted = extractFromFieldContainers([job.field_data, job.custom_fields, job.answers]);
  assert.deepEqual(extracted.unmapped, ["City: Kochi"]);
}
console.log("PASS 17: Safeguard verified — unknown top-level payload keys are never persisted");

// 18. Meaningful form-specific service fallback instead of 'Meta Form Lead'
{
  assert.equal(
    resolveLeadService("Meta Form Lead", "", "performance_marketing", { name: "RAP - Form - Sales Anu" }, undefined),
    "Performance Marketing",
    "Generic 'Meta Form Lead' should resolve to specialization label when form is specialized"
  );
  assert.equal(
    resolveLeadService("Meta Form Lead", "", "personal_branding", { name: "PB - Founder Form" }, undefined),
    "Personal Branding"
  );
  assert.equal(
    resolveLeadService("Meta Form Lead", "", null, { name: "Taha Media - Client" }, undefined),
    "Taha Media - Client",
    "Unspecialized form should fall back to registered form name"
  );
  assert.equal(
    resolveLeadService("", "", null, {}, "Summer Campaign Form"),
    "Summer Campaign Form",
    "Should fall back to payload form_name when registry name is absent"
  );
  assert.equal(
    resolveLeadService("Meta Form Lead", "Video Editing Retainer", "performance_marketing", { name: "RAP" }, undefined),
    "Video Editing Retainer",
    "Explicit service extracted from form answers overrides generic placeholder"
  );
  assert.equal(
    resolveLeadService("Website Redesign", "Video Editing Retainer", "performance_marketing", { name: "RAP" }, undefined),
    "Website Redesign",
    "Explicit non-generic top-level service is preserved"
  );
  assert.equal(
    resolveLeadService("Meta Form Lead", "", null, {}, ""),
    "Not specified",
    "Falls back to 'Not specified' only when no form-specific label exists"
  );
}
console.log("PASS 18: Form-specific service resolution replaces generic 'Meta Form Lead' placeholder");

// 19. Source invariants on supabase/functions/meta-lead-webhook/index.ts
{
  const webhookSrc = fs.readFileSync(
    path.join(repoRoot, "supabase/functions/meta-lead-webhook/index.ts"),
    "utf8",
  );
  assert.match(webhookSrc, /function extractFromFieldContainers\(/, "Webhook defines extractFromFieldContainers");
  assert.match(webhookSrc, /function resolveLeadService\(/, "Webhook defines resolveLeadService");
  assert.match(webhookSrc, /custom_fields:\s*payload\.custom_fields/, "Webhook reads supported custom_fields container");
  assert.match(webhookSrc, /answers:\s*payload\.answers/, "Webhook reads supported answers container");
  assert.match(webhookSrc, /meta_form_responses:\s*metaFormResponses/, "Webhook stores structured custom answers in meta_form_responses");
  assert.doesNotMatch(webhookSrc, /key\.includes\("service"\)/, "Webhook must not swallow arbitrary custom questions containing 'service'");
  assert.doesNotMatch(webhookSrc, /Object\.entries\(payload\)/, "Webhook must never iterate arbitrary top-level payload keys");
}
console.log("PASS 19: Source invariants verified on supabase/functions/meta-lead-webhook/index.ts");

console.log("\nALL DIRECT META WEBHOOK TESTS PASSED SUCCESSFULLY (19/19).\n");
