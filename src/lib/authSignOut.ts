export interface AuthSignOutClient {
  signOut: (options?: { scope?: 'global' | 'local' | 'others' }) => Promise<{ error: unknown | null }>;
}

export interface StorageLike {
  length: number;
  key: (index: number) => string | null;
  removeItem: (key: string) => void;
}

export interface LocalSignOutResult {
  ok: boolean;
  error: unknown | null;
  sessionAlreadyMissing: boolean;
  clearedLocalSession: boolean;
}

export function deriveSupabaseStorageKey(supabaseUrl?: string | null, explicitKey?: string | null): string | null {
  if (explicitKey && explicitKey.trim()) {
    return explicitKey.trim();
  }
  if (!supabaseUrl || typeof supabaseUrl !== 'string') {
    return null;
  }
  try {
    const hostname = new URL(supabaseUrl).hostname;
    const projectRef = hostname.split('.')[0]?.trim();
    return projectRef ? `sb-${projectRef}-auth-token` : null;
  } catch {
    return null;
  }
}

export function isSessionMissingAuthError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; status?: unknown; message?: unknown; name?: unknown };
  const code = typeof err.code === 'string' ? err.code.trim().toLowerCase() : '';
  const message = typeof err.message === 'string' ? err.message.toLowerCase() : '';
  const name = typeof err.name === 'string' ? err.name.toLowerCase() : '';
  const status = typeof err.status === 'number' ? err.status : null;

  if (code === 'session_not_found' || code === 'user_not_found') return true;
  if (name === 'authsessionmissingerror') return true;
  if (
    message.includes('session_not_found') ||
    message.includes('session from session_id claim in jwt does not exist') ||
    message.includes('auth session missing')
  ) {
    return true;
  }
  if (status === 401 || status === 404) return true;
  return false;
}

export function clearLocalSupabaseAuthStorage(
  storages: Array<StorageLike | null | undefined>,
  storageKey: string | null,
): string[] {
  const removedKeys: string[] = [];
  if (!storageKey) return removedKeys;

  const exactKeys = new Set([
    storageKey,
    `${storageKey}-code-verifier`,
    `${storageKey}-user`,
  ]);

  for (const storage of storages) {
    if (!storage) continue;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key) continue;
        if (exactKeys.has(key) || key.startsWith(`${storageKey}.`) || key.startsWith(`${storageKey}-`)) {
          keysToRemove.push(key);
        }
      }
      for (const key of exactKeys) {
        if (!keysToRemove.includes(key)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
        removedKeys.push(key);
      }
    } catch {
      // Ignore storage access errors (e.g. private browsing restrictions)
    }
  }

  return removedKeys;
}

export async function performLocalSignOut(params: {
  authClient: AuthSignOutClient;
  supabaseUrl?: string | null;
  storageKey?: string | null;
  storages?: Array<StorageLike | null | undefined>;
  onLocalStateCleared?: () => void;
  logger?: Pick<Console, 'warn' | 'error'>;
}): Promise<LocalSignOutResult> {
  const { authClient, supabaseUrl, onLocalStateCleared } = params;
  const logger = params.logger ?? console;
  const storageKey = deriveSupabaseStorageKey(supabaseUrl, params.storageKey);
  const storages =
    params.storages ??
    (typeof window !== 'undefined'
      ? [window.localStorage, window.sessionStorage]
      : []);

  let signOutError: unknown | null = null;
  let sessionAlreadyMissing = false;

  try {
    const result = await authClient.signOut({ scope: 'local' });
    if (result?.error) {
      signOutError = result.error;
    }
  } catch (thrownError) {
    signOutError = thrownError;
  }

  if (signOutError) {
    sessionAlreadyMissing = isSessionMissingAuthError(signOutError);
    if (sessionAlreadyMissing) {
      logger.warn('[auth] Remote session already missing during local sign-out; clearing local browser session.', signOutError);
    } else {
      logger.error('[auth] Sign-out request failed; forcing local browser session cleanup.', signOutError);
    }
  }

  // Always clear local browser auth storage so a page reload cannot restore a stale session,
  // even when Supabase returned session_not_found or a network failure prevented _removeSession().
  clearLocalSupabaseAuthStorage(storages, storageKey);

  // Always reset React auth state immediately rather than relying solely on SIGNED_OUT.
  onLocalStateCleared?.();

  return {
    ok: !signOutError || sessionAlreadyMissing,
    error: signOutError,
    sessionAlreadyMissing,
    clearedLocalSession: true,
  };
}
