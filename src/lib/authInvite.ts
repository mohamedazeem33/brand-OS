// Pure helpers for detecting and cleaning up Supabase employee invitation callbacks.

export const INVITE_CALLBACK_PATH = '/auth/invite';
const INVITE_ERROR_CODES = new Set(['403', '422', '410', 'otp_expired']);

export interface AuthCallbackLocation {
  pathname?: string;
  hash?: string;
  search?: string;
}

export interface AuthCallbackInspection {
  isInviteError: boolean;
  isInviteCallback: boolean;
  isRecoveryCallback: boolean;
}

function normalizePathname(pathname?: string): string {
  if (!pathname) return '/';
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') return '/';
  return trimmed.replace(/\/+$/, '');
}

export function inspectAuthCallbackLocation(loc: AuthCallbackLocation): AuthCallbackInspection {
  const hashRaw = (loc.hash || '').replace(/^#/, '');
  const searchRaw = (loc.search || '').replace(/^\?/, '');
  const hashParams = new URLSearchParams(hashRaw);
  const searchParams = new URLSearchParams(searchRaw);

  const errCode = (hashParams.get('error_code') || searchParams.get('error_code') || '').trim().toLowerCase();
  const isInviteError = INVITE_ERROR_CODES.has(errCode);

  const hashType = (hashParams.get('type') || '').trim().toLowerCase();
  const searchType = (searchParams.get('type') || '').trim().toLowerCase();
  const normalizedPath = normalizePathname(loc.pathname);

  const isInviteCallback =
    !isInviteError &&
    (hashType === 'invite' || searchType === 'invite' || normalizedPath === INVITE_CALLBACK_PATH);

  const isRecoveryCallback =
    !isInviteError &&
    (hashType === 'recovery' || searchType === 'recovery');

  return {
    isInviteError,
    isInviteCallback,
    isRecoveryCallback,
  };
}

export function shouldRouteToSetPassword({
  authEvent,
  hasSession,
  pendingInvite,
}: {
  authEvent: string;
  hasSession: boolean;
  pendingInvite: boolean;
}): boolean {
  if (authEvent === 'PASSWORD_RECOVERY') {
    return true;
  }
  if (!pendingInvite || !hasSession) {
    return false;
  }
  return authEvent === 'SIGNED_IN' || authEvent === 'INITIAL_SESSION';
}

export function cleanAuthCallbackUrl(win?: Pick<Window, 'location' | 'history'>): void {
  const target = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target?.location || !target?.history?.replaceState) return;
  const normalizedPath = normalizePathname(target.location.pathname);
  const hasHash = Boolean(target.location.hash && target.location.hash.length > 1);
  if (normalizedPath === INVITE_CALLBACK_PATH || hasHash) {
    target.history.replaceState({}, '', '/');
  }
}
