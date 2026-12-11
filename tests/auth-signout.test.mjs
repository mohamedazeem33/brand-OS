// ============================================================================
// Production CRM Sign-Out Regression Test Suite
//
// Directly transpiles and imports the actual src/lib/authSignOut.ts module
// via esbuild so tests execute real production code, plus verifies src/App.tsx
// auth-state and race-guard invariants.
// ============================================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// Load the real src/lib/authSignOut.ts module directly
const authSignOutTs = fs.readFileSync(path.join(repoRoot, "src/lib/authSignOut.ts"), "utf8");
const { code: compiledJs } = await transform(authSignOutTs, { loader: "ts", format: "esm", target: "esnext" });
const authSignOut = await import(`data:text/javascript;base64,${Buffer.from(compiledJs, "utf8").toString("base64")}`);

const {
  deriveSupabaseStorageKey,
  isSessionMissingAuthError,
  clearLocalSupabaseAuthStorage,
  performLocalSignOut,
} = authSignOut;

function createMemoryStorage(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

const TEST_URL = "https://eoxqivrmoecbfzyygryb.supabase.co";
const EXPECTED_KEY = "sb-eoxqivrmoecbfzyygryb-auth-token";

console.log("Running CRM Sign-Out Regression Tests...\n");

// 1. Normal logout (uses scope: 'local', clears storage, resets React state)
{
  const calls = [];
  const localStorage = createMemoryStorage({
    [EXPECTED_KEY]: JSON.stringify({ access_token: "tok-1", refresh_token: "ref-1" }),
    [`${EXPECTED_KEY}-code-verifier`]: "cv-1",
    [`${EXPECTED_KEY}-user`]: JSON.stringify({ id: "u1" }),
    "unrelated-ui-pref": "keep-me",
  });
  const reactState = { session: { user: { id: "u1" } }, profile: { id: "u1" }, view: "workspace" };
  const logs = { warn: [], error: [] };

  const res = await performLocalSignOut({
    authClient: {
      signOut: async (options) => {
        calls.push(options);
        return { error: null };
      },
    },
    supabaseUrl: TEST_URL,
    storages: [localStorage],
    onLocalStateCleared: () => {
      reactState.session = null;
      reactState.profile = null;
      reactState.view = "login";
    },
    logger: {
      warn: (...args) => logs.warn.push(args),
      error: (...args) => logs.error.push(args),
    },
  });

  assert.deepEqual(calls, [{ scope: "local" }], "Normal logout must use scope: 'local' so other devices stay signed in");
  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.sessionAlreadyMissing, false);
  assert.equal(res.clearedLocalSession, true);
  assert.equal(reactState.session, null);
  assert.equal(reactState.profile, null);
  assert.equal(reactState.view, "login");
  assert.equal(localStorage.getItem(EXPECTED_KEY), null);
  assert.equal(localStorage.getItem(`${EXPECTED_KEY}-code-verifier`), null);
  assert.equal(localStorage.getItem(`${EXPECTED_KEY}-user`), null);
  assert.equal(localStorage.getItem("unrelated-ui-pref"), "keep-me", "Unrelated storage keys must not be removed");
  assert.equal(logs.warn.length, 0);
  assert.equal(logs.error.length, 0);
}
console.log("PASS 1: Normal logout uses scope='local', clears auth storage, preserves unrelated keys, resets React state");

// 2. session_not_found returned by Supabase (exact production error payload)
{
  const prodError = {
    code: "session_not_found",
    message: "Session from session_id claim in JWT does not exist",
    status: 403,
  };
  assert.equal(isSessionMissingAuthError(prodError), true);

  const localStorage = createMemoryStorage({
    [EXPECTED_KEY]: JSON.stringify({ access_token: "stale-jwt" }),
    [`${EXPECTED_KEY}.0`]: "chunk-0",
  });
  const reactState = { session: { user: { id: "u1" } }, profile: { id: "u1" }, view: "workspace" };
  const logs = { warn: [], error: [] };

  const res = await performLocalSignOut({
    authClient: {
      signOut: async () => ({ error: prodError }),
    },
    supabaseUrl: TEST_URL,
    storages: [localStorage],
    onLocalStateCleared: () => {
      reactState.session = null;
      reactState.profile = null;
      reactState.view = "login";
    },
    logger: {
      warn: (...args) => logs.warn.push(args),
      error: (...args) => logs.error.push(args),
    },
  });

  assert.equal(res.ok, true, "session_not_found should resolve cleanly as local sign-out");
  assert.equal(res.sessionAlreadyMissing, true);
  assert.equal(res.clearedLocalSession, true);
  assert.equal(reactState.session, null);
  assert.equal(reactState.profile, null);
  assert.equal(reactState.view, "login");
  assert.equal(localStorage.getItem(EXPECTED_KEY), null, "Stale token must be removed from localStorage");
  assert.equal(localStorage.getItem(`${EXPECTED_KEY}.0`), null, "Chunked auth keys must be removed");
  assert.equal(logs.warn.length, 1, "session_not_found must be logged as a warning, not silently swallowed");
}
console.log("PASS 2: session_not_found clears local browser storage and returns cleanly to login screen");

// 3. Network failure (both returned error and thrown TypeError)
{
  // 3a. Returned network error
  const localStorageA = createMemoryStorage({ [EXPECTED_KEY]: "stale-token-a" });
  const reactA = { session: { user: { id: "u1" } }, profile: { id: "u1" }, view: "workspace" };
  const errorsA = [];

  const resA = await performLocalSignOut({
    authClient: {
      signOut: async () => ({ error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } }),
    },
    supabaseUrl: TEST_URL,
    storages: [localStorageA],
    onLocalStateCleared: () => {
      reactA.session = null;
      reactA.profile = null;
      reactA.view = "login";
    },
    logger: { warn: () => {}, error: (...args) => errorsA.push(args) },
  });

  assert.equal(resA.ok, false);
  assert.equal(resA.clearedLocalSession, true);
  assert.equal(reactA.view, "login");
  assert.equal(localStorageA.getItem(EXPECTED_KEY), null);
  assert.equal(errorsA.length, 1, "Network error must be logged, not silently ignored");

  // 3b. Thrown exception during signOut
  const localStorageB = createMemoryStorage({ [EXPECTED_KEY]: "stale-token-b" });
  const reactB = { session: { user: { id: "u2" } }, profile: { id: "u2" }, view: "workspace" };
  const errorsB = [];

  const resB = await performLocalSignOut({
    authClient: {
      signOut: async () => {
        throw new TypeError("NetworkError when attempting to fetch resource.");
      },
    },
    supabaseUrl: TEST_URL,
    storages: [localStorageB],
    onLocalStateCleared: () => {
      reactB.session = null;
      reactB.profile = null;
      reactB.view = "login";
    },
    logger: { warn: () => {}, error: (...args) => errorsB.push(args) },
  });

  assert.equal(resB.ok, false);
  assert.equal(resB.clearedLocalSession, true);
  assert.equal(reactB.session, null);
  assert.equal(reactB.profile, null);
  assert.equal(reactB.view, "login");
  assert.equal(localStorageB.getItem(EXPECTED_KEY), null);
  assert.equal(errorsB.length, 1, "Thrown exception must be logged, not silently ignored");
}
console.log("PASS 3: Network errors and thrown exceptions are logged while reliably clearing local session");

// 4. Reload after logout does not restore the old session
{
  const localStorage = createMemoryStorage({
    [EXPECTED_KEY]: JSON.stringify({ access_token: "old-session-jwt", expires_at: 9999999999 }),
  });
  const sessionStorage = createMemoryStorage({
    [EXPECTED_KEY]: JSON.stringify({ access_token: "old-session-jwt" }),
  });

  // Logout fails on server with session_not_found
  await performLocalSignOut({
    authClient: {
      signOut: async () => ({ error: { code: "session_not_found", message: "Session from session_id claim in JWT does not exist" } }),
    },
    supabaseUrl: TEST_URL,
    storages: [localStorage, sessionStorage],
    logger: { warn: () => {}, error: () => {} },
  });

  // Simulate browser reload reading session back from storage
  const storageKey = deriveSupabaseStorageKey(TEST_URL);
  const restoredFromLocal = localStorage.getItem(storageKey);
  const restoredFromSession = sessionStorage.getItem(storageKey);
  assert.equal(restoredFromLocal, null, "Reload must not restore old session from localStorage");
  assert.equal(restoredFromSession, null, "Reload must not restore old session from sessionStorage");
}
console.log("PASS 4: Reload after failed/session_not_found logout does not restore old session");

// 5. Other browser sessions are NOT unintentionally terminated (scope: 'local' enforced)
{
  const serverSessions = new Map([
    ["browser-A-session", { active: true }],
    ["browser-B-session", { active: true }],
  ]);

  const authClient = {
    signOut: async (options) => {
      assert.equal(options?.scope, "local", "Must pass scope: 'local'");
      if (options?.scope === "global") {
        serverSessions.clear();
      } else if (options?.scope === "local") {
        serverSessions.delete("browser-A-session");
      }
      return { error: null };
    },
  };

  await performLocalSignOut({
    authClient,
    supabaseUrl: TEST_URL,
    storages: [createMemoryStorage({ [EXPECTED_KEY]: "tok-A" })],
    logger: { warn: () => {}, error: () => {} },
  });

  assert.equal(serverSessions.has("browser-A-session"), false, "Current browser session terminated");
  assert.equal(serverSessions.has("browser-B-session"), true, "Other browser/device session remains active");
}
console.log("PASS 5: Other browser sessions remain active (scope='local' enforced)");

// 6. Source invariants on src/App.tsx (no raw global signOut, race guards present)
{
  const appSrc = fs.readFileSync(path.join(repoRoot, "src/App.tsx"), "utf8");
  assert.doesNotMatch(appSrc, /supabase\.auth\.signOut\s*\(/, "src/App.tsx must use performLocalSignOut instead of raw supabase.auth.signOut()");
  assert.match(appSrc, /performLocalSignOut\(/, "src/App.tsx calls performLocalSignOut");
  assert.match(appSrc, /authEpochRef/, "src/App.tsx guards against stale async auth/profile races");
  assert.match(appSrc, /return \(\) => \{ cancelled = true; \};/, "src/App.tsx cancels stale profile lookups on auth change");
  assert.match(appSrc, /event === 'SIGNED_OUT'[\s\S]*?setSession\(null\)[\s\S]*?setProfile\(null\)[\s\S]*?setView\('login'\)/, "SIGNED_OUT clears session, profile, and view consistently");
  assert.match(appSrc, /inspectAuthCallbackLocation\(window\.location\)[\s\S]*?setView\('invite_error'\);\s*return;[\s\S]*?supabase\.auth\.getSession\(\)/, "Invite error_code is checked synchronously before getSession()");
  assert.match(appSrc, /setAuthError\(message\);\s*await performLocalSignOut\([\s\S]*?onLocalStateCleared:\s*\(\)\s*=>\s*resetLocalAuthState\(message\)/, "Deactivation error message is set before signOut and preserved unconditionally");
}
console.log("PASS 6: src/App.tsx auth-state consistency and race-guard invariants verified");

// 7. Deactivated-user sign-out race: synchronous SIGNED_OUT triggers effect cleanup during signOut
{
  const expectedMessage = "This account has been deactivated. Please contact your administrator.";
  const localStorage = createMemoryStorage({
    [EXPECTED_KEY]: JSON.stringify({ access_token: "deactivated-user-jwt" }),
  });

  // Simulate React state + profile effect cleanup triggered synchronously by SIGNED_OUT
  let effectCancelled = false;
  const reactState = {
    session: { user: { id: "deactivated-1" } },
    profile: null,
    view: "loading",
    authError: "",
  };

  const resetLocalAuthState = (nextError = "") => {
    reactState.session = null;
    reactState.profile = null;
    reactState.authError = nextError;
    reactState.view = "login";
  };

  // Mirrors the fixed src/App.tsx profile-effect branch:
  // 1) Set authError BEFORE performLocalSignOut
  // 2) Inside authClient.signOut({ scope: 'local' }), GoTrueClient synchronously emits SIGNED_OUT,
  //    which sets session = null and runs the effect cleanup (effectCancelled = true)
  // 3) onLocalStateCleared still runs resetLocalAuthState(expectedMessage) without gating on effectCancelled
  reactState.authError = expectedMessage;

  const res = await performLocalSignOut({
    authClient: {
      signOut: async (options) => {
        assert.equal(options?.scope, "local");
        // Simulate synchronous SIGNED_OUT listener firing before signOut resolves
        reactState.session = null;
        reactState.profile = null;
        reactState.view = "login";
        effectCancelled = true; // React effect cleanup runs when session becomes null
        return { error: null };
      },
    },
    supabaseUrl: TEST_URL,
    storages: [localStorage],
    onLocalStateCleared: () => resetLocalAuthState(expectedMessage),
    logger: { warn: () => {}, error: () => {} },
  });

  assert.equal(effectCancelled, true, "Test confirms synchronous SIGNED_OUT triggered effect cleanup mid-signOut");
  assert.equal(res.ok, true);
  assert.equal(res.clearedLocalSession, true);
  assert.equal(reactState.session, null);
  assert.equal(reactState.profile, null);
  assert.equal(reactState.view, "login");
  assert.equal(reactState.authError, expectedMessage, "Deactivation error message must survive synchronous SIGNED_OUT cleanup");
  assert.equal(localStorage.getItem(EXPECTED_KEY), null);
}
console.log("PASS 7: Deactivated-user sign-out preserves deactivation message despite synchronous SIGNED_OUT cleanup");

console.log("\nALL CRM SIGN-OUT REGRESSION TESTS PASSED (7/7).\n");
