// ============================================================================
// Employee Invitation Redirect & Password Setup Flow Test Suite
//
// Directly transpiles and executes src/lib/authInvite.ts and the real
// resolveTrustedInviteRedirectUrl() helper from supabase/functions/team-admin/index.ts
// via esbuild, plus verifies src/App.tsx and team-admin invariants.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const authInviteTs = fs.readFileSync(path.join(repoRoot, "src/lib/authInvite.ts"), "utf8");
const { code: compiledJs } = await transform(authInviteTs, {
  loader: "ts",
  format: "esm",
  target: "esnext",
});
const authInvite = await import(
  `data:text/javascript;base64,${Buffer.from(compiledJs, "utf8").toString("base64")}`
);

const {
  INVITE_CALLBACK_PATH,
  inspectAuthCallbackLocation,
  shouldRouteToSetPassword,
  cleanAuthCallbackUrl,
} = authInvite;

// Extract and compile the real resolveTrustedInviteRedirectUrl helper from team-admin/index.ts
const teamAdminSrc = fs.readFileSync(
  path.join(repoRoot, "supabase/functions/team-admin/index.ts"),
  "utf8",
);
const helperMatch = teamAdminSrc.match(
  /const TRUSTED_PRODUCTION_APP_ORIGIN =[\s\S]*?function resolveTrustedInviteRedirectUrl\([\s\S]*?\n\}/,
);
assert.ok(helperMatch, "Expected resolveTrustedInviteRedirectUrl helper in team-admin/index.ts");
const { code: teamAdminHelperJs } = await transform(
  `${helperMatch[0]}\nexport { resolveTrustedInviteRedirectUrl };`,
  { loader: "ts", format: "esm", target: "esnext" },
);
const { resolveTrustedInviteRedirectUrl } = await import(
  `data:text/javascript;base64,${Buffer.from(teamAdminHelperJs, "utf8").toString("base64")}`
);

console.log("Running Employee Invitation Redirect & Password Setup Tests...\n");

// 1. team-admin Edge Function uses top-level redirectTo and enforces trusted origin allowlist
{
  assert.match(
    teamAdminSrc,
    /const redirectTo = resolveTrustedInviteRedirectUrl\(rawAppUrl\);\s*if \(!redirectTo\) return errorResponse\("Untrusted or invalid application URL\.", 400\);/,
    "team-admin must validate app_url via resolveTrustedInviteRedirectUrl and return 400 before inviting",
  );
  assert.match(
    teamAdminSrc,
    /supabase\.auth\.admin\.inviteUserByEmail\(\s*email\s*,\s*\{\s*data:\s*\{\s*full_name:\s*fullName\s*\},\s*redirectTo,\s*\}\s*\)/,
    "team-admin must pass redirectTo at top-level of inviteUserByEmail options",
  );
  assert.doesNotMatch(
    teamAdminSrc,
    /inviteUserByEmail\([\s\S]*?options:\s*\{\s*redirectTo\s*\}/,
    "team-admin must NOT nest redirectTo inside an inner options object",
  );

  // Exact production origin accepted (with or without trailing slash)
  assert.equal(
    resolveTrustedInviteRedirectUrl("https://taha-media-crm.vercel.app"),
    "https://taha-media-crm.vercel.app/auth/invite",
  );
  assert.equal(
    resolveTrustedInviteRedirectUrl("https://taha-media-crm.vercel.app/"),
    "https://taha-media-crm.vercel.app/auth/invite",
  );

  // Valid localhost and 127.0.0.1 development origins accepted
  assert.equal(
    resolveTrustedInviteRedirectUrl("http://localhost:5173"),
    "http://localhost:5173/auth/invite",
  );
  assert.equal(
    resolveTrustedInviteRedirectUrl("http://localhost:5174/"),
    "http://localhost:5174/auth/invite",
  );
  assert.equal(
    resolveTrustedInviteRedirectUrl("http://127.0.0.1:5175"),
    "http://127.0.0.1:5175/auth/invite",
  );

  // Malicious, untrusted, non-HTTPS prod, malformed, credentialed, and path/query URLs rejected
  const rejectedInputs = [
    "https://evil.com",
    "https://taha-media-crm.vercel.app.evil.com",
    "http://taha-media-crm.vercel.app",
    "https://taha-media-crm.vercel.app:8443",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "not-a-valid-url",
    "",
    "   ",
    null,
    undefined,
    "https://user:pass@taha-media-crm.vercel.app",
    "http://admin@localhost:5174",
    "https://taha-media-crm.vercel.app/admin",
    "https://taha-media-crm.vercel.app?next=https://evil.com",
    "https://taha-media-crm.vercel.app#frag",
    "http://localhost",
    "https://localhost:5174",
    "http://localhost.evil.com:5174",
    "http://127.0.0.1",
  ];
  for (const bad of rejectedInputs) {
    assert.equal(
      resolveTrustedInviteRedirectUrl(bad),
      null,
      `Expected app_url '${String(bad)}' to be rejected`,
    );
  }
}
console.log("PASS 1: team-admin enforces trusted app_url origins and passes top-level redirectTo");

// 2. Invite callback detection from URL hash and /auth/invite pathname
{
  assert.equal(INVITE_CALLBACK_PATH, "/auth/invite");

  const withHash = inspectAuthCallbackLocation({
    pathname: "/auth/invite",
    hash: "#access_token=abc&refresh_token=xyz&type=invite",
    search: "",
  });
  assert.equal(withHash.isInviteCallback, true);
  assert.equal(withHash.isInviteError, false);
  assert.equal(withHash.isRecoveryCallback, false);

  const rootWithHash = inspectAuthCallbackLocation({
    pathname: "/",
    hash: "#access_token=abc&type=invite",
    search: "",
  });
  assert.equal(rootWithHash.isInviteCallback, true);
  assert.equal(rootWithHash.isInviteError, false);

  const afterHashClear = inspectAuthCallbackLocation({
    pathname: "/auth/invite",
    hash: "",
    search: "",
  });
  assert.equal(afterHashClear.isInviteCallback, true);
  assert.equal(afterHashClear.isInviteError, false);

  const trailingSlash = inspectAuthCallbackLocation({
    pathname: "/auth/invite/",
    hash: "",
    search: "",
  });
  assert.equal(trailingSlash.isInviteCallback, true);

  const normalRoute = inspectAuthCallbackLocation({
    pathname: "/",
    hash: "",
    search: "",
  });
  assert.equal(normalRoute.isInviteCallback, false);
  assert.equal(normalRoute.isInviteError, false);
  assert.equal(normalRoute.isRecoveryCallback, false);
}
console.log("PASS 2: Invite callback detection handles type=invite hash and /auth/invite route");

// 3. Expired/invalid invite error detection takes precedence
{
  for (const code of ["403", "422", "410", "otp_expired"]) {
    const res = inspectAuthCallbackLocation({
      pathname: "/auth/invite",
      hash: `#error=access_denied&error_code=${code}`,
      search: "",
    });
    assert.equal(res.isInviteError, true, `Expected error_code=${code} to be flagged as invite error`);
    assert.equal(res.isInviteCallback, false, `Expired invite (${code}) must not enter set_password`);
  }
}
console.log("PASS 3: Expired and invalid invite error codes route to invite_error");

// 4. Event-ordering & race scenarios for invite, recovery, and ordinary login
{
  // Helper mirroring App.tsx mount/auth state transitions
  function createAuthMachine(initialLocation) {
    const initial = inspectAuthCallbackLocation(initialLocation);
    let pendingInvite = initial.isInviteCallback;
    let view = initial.isInviteError ? "invite_error" : "loading";
    let session = null;
    let inviteEmail = "";

    const handleGetSession = (nextSession) => {
      if (shouldRouteToSetPassword({ authEvent: "INITIAL_SESSION", hasSession: Boolean(nextSession), pendingInvite })) {
        pendingInvite = false;
        session = nextSession;
        inviteEmail = nextSession?.user?.email ?? "";
        view = "set_password";
        return;
      }
      session = nextSession;
      if (!nextSession) {
        view = "login";
      } else {
        view = "workspace";
      }
    };

    const handleManualSignIn = (nextSession) => {
      pendingInvite = false;
      handleAuthEvent("SIGNED_IN", nextSession);
    };

    const handleAuthEvent = (event, nextSession) => {
      if (shouldRouteToSetPassword({ authEvent: event, hasSession: Boolean(nextSession), pendingInvite })) {
        pendingInvite = false;
        session = nextSession;
        inviteEmail = nextSession?.user?.email ?? "";
        view = "set_password";
      } else if (event === "SIGNED_OUT") {
        pendingInvite = false;
        session = null;
        view = "login";
      } else {
        session = nextSession;
        if (nextSession && view !== "set_password") {
          view = "workspace";
        }
      }
    };

    return {
      handleGetSession,
      handleAuthEvent,
      handleManualSignIn,
      state: () => ({ view, session, inviteEmail, pendingInvite }),
    };
  }

  // Scenario A: INITIAL_SESSION(null) followed by SIGNED_IN(session) on invite callback
  {
    const m = createAuthMachine({ pathname: "/auth/invite", hash: "#access_token=t&type=invite", search: "" });
    m.handleAuthEvent("INITIAL_SESSION", null);
    assert.equal(m.state().pendingInvite, true, "INITIAL_SESSION(null) must preserve pendingInvite");
    m.handleAuthEvent("SIGNED_IN", { user: { email: "new.hire@taha.in" } });
    assert.equal(m.state().view, "set_password");
    assert.equal(m.state().inviteEmail, "new.hire@taha.in");
    assert.equal(m.state().pendingInvite, false);
  }

  // Scenario A2: getSession() resolves with null BEFORE invitation SIGNED_IN(session) arrives
  {
    const m = createAuthMachine({ pathname: "/auth/invite", hash: "#access_token=t&type=invite", search: "" });
    m.handleGetSession(null);
    assert.equal(m.state().pendingInvite, true, "getSession(null) must NOT clear pendingInvite while invite callback is processing");
    m.handleAuthEvent("SIGNED_IN", { user: { email: "delayed.invite@taha.in" } });
    assert.equal(m.state().view, "set_password", "Subsequent invitation SIGNED_IN must still route to set_password");
    assert.equal(m.state().inviteEmail, "delayed.invite@taha.in");
    assert.equal(m.state().pendingInvite, false);
  }

  // Scenario A3: Manual password sign-in after landing on /auth/invite without tokens routes to workspace
  {
    const m = createAuthMachine({ pathname: "/auth/invite", hash: "", search: "" });
    m.handleGetSession(null);
    m.handleManualSignIn({ user: { email: "manual.user@taha.in" } });
    assert.equal(m.state().view, "workspace");
    assert.equal(m.state().pendingInvite, false);
  }

  // Scenario B: getSession(session) completing before onAuthStateChange
  {
    const m = createAuthMachine({ pathname: "/auth/invite", hash: "", search: "" });
    m.handleGetSession({ user: { email: "fast.session@taha.in" } });
    assert.equal(m.state().view, "set_password");
    assert.equal(m.state().inviteEmail, "fast.session@taha.in");
    assert.equal(m.state().pendingInvite, false);
    // Subsequent SIGNED_IN event keeps view on set_password without breaking state
    m.handleAuthEvent("SIGNED_IN", { user: { email: "fast.session@taha.in" } });
    assert.equal(m.state().view, "set_password");
  }

  // Scenario C: Ordinary SIGNED_IN after logout MUST NOT trigger Set Password
  {
    const m = createAuthMachine({ pathname: "/auth/invite", hash: "", search: "" });
    m.handleAuthEvent("SIGNED_OUT", null);
    assert.equal(m.state().view, "login");
    assert.equal(m.state().pendingInvite, false);
    m.handleAuthEvent("SIGNED_IN", { user: { email: "existing.user@taha.in" } });
    assert.equal(m.state().view, "workspace");
  }

  // Scenario D: Password recovery still works on root URL
  {
    const m = createAuthMachine({ pathname: "/", hash: "", search: "" });
    m.handleAuthEvent("PASSWORD_RECOVERY", { user: { email: "recover@taha.in" } });
    assert.equal(m.state().view, "set_password");
    assert.equal(m.state().inviteEmail, "recover@taha.in");
  }
}
console.log("PASS 4: Event-ordering races, recovery, and post-logout ordinary SIGNED_IN verified");

// 5. Successful password setup cleans URL; failed password setup leaves URL intact
{
  const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");

  // Source invariant: cleanAuthCallbackUrl() runs ONLY after `if (updateError) { ... return; }`
  assert.match(
    appSrc,
    /const \{ error: updateError \} = await supabase\.auth\.updateUser\(\{ password \}\);[\s\S]*?if \(updateError\) \{[\s\S]*?return;\s*\}\s*cleanAuthCallbackUrl\(\);\s*setDone\(true\);/,
    "SetPassword must clean callback URL immediately after updateUser succeeds, and never when updateUser fails",
  );

  // Simulation: failed update leaves URL untouched; successful update cleans /auth/invite
  let currentPath = "/auth/invite";
  let currentHash = "#type=invite";
  const mockWin = {
    location: {
      get pathname() { return currentPath; },
      get hash() { return currentHash; },
    },
    history: {
      replaceState(_state, _title, nextUrl) {
        currentPath = nextUrl;
        currentHash = "";
      },
    },
  };

  // Failed password update -> do NOT call cleanAuthCallbackUrl
  const failedUpdate = { error: { message: "Password too weak" } };
  if (!failedUpdate.error) cleanAuthCallbackUrl(mockWin);
  assert.equal(currentPath, "/auth/invite", "Failed password setup must leave invite URL intact");
  assert.equal(currentHash, "#type=invite");

  // Successful password update -> cleans URL to "/"
  const succeededUpdate = { error: null };
  if (!succeededUpdate.error) cleanAuthCallbackUrl(mockWin);
  assert.equal(currentPath, "/", "Successful password setup must clean URL to /");
  assert.equal(currentHash, "");
}
console.log("PASS 5: Successful password setup cleans URL; failed setup preserves URL");

// 6. src/App.tsx wiring invariants
{
  const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /const INITIAL_AUTH_CALLBACK =[\s\S]*?inspectAuthCallbackLocation\(window\.location\)/);
  assert.match(appSrc, /pendingInviteRef = useRef\(INITIAL_AUTH_CALLBACK\.isInviteCallback\)/);
  assert.match(appSrc, /shouldRouteToSetPassword\(/);
  assert.match(appSrc, /handlePasswordSetupComplete[\s\S]*?cleanAuthCallbackUrl\(\)[\s\S]*?setView\(session \? 'loading' : 'login'\)/);
  // Ensure getSession() does NOT clear pendingInviteRef when data.session is null
  assert.doesNotMatch(
    appSrc,
    /if \(!data\.session\) \{\s*pendingInviteRef\.current = false;/,
    "getSession(null) must not prematurely clear pendingInviteRef before SIGNED_IN arrives",
  );
  assert.match(
    appSrc,
    /onBeforeSignIn=\{\(\) => \{ pendingInviteRef\.current = false; \}\}/,
    "Manual password sign-in clears pendingInviteRef so ordinary login never enters set_password",
  );
}
console.log("PASS 6: src/App.tsx wires synchronous invite capture, SetPassword routing, and workspace redirect");

console.log("\nALL EMPLOYEE INVITATION REDIRECT & PASSWORD SETUP TESTS PASSED (6/6).\n");
