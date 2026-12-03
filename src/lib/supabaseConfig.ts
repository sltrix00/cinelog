// Lightweight Supabase configuration flags.
// Kept separate from ./supabase so the initial bundle does not pull in
// @supabase/supabase-js (~220 KB) just to know whether cloud mode is available.

export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
export const supabaseKey =
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ||
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ||
  '';

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseKey &&
    !supabaseUrl.includes('YOUR-PROJECT-REF') &&
    !supabaseKey.includes('xxxxxxxx')
);

/** Lazily loads the full Supabase client module (separate chunk). */
export function loadSupabase() {
  return import('./supabase');
}

/**
 * Checks URL params/hash and browser storage for signs of an active or pending
 * Supabase session so pure landing/demo visitors skip loading @supabase/supabase-js.
 */
export function hasPendingAuthSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const search = new URLSearchParams(window.location.search);
    if (search.has('code') || search.has('error') || search.has('token_hash')) {
      return true;
    }
    const hash = window.location.hash;
    if (
      hash.includes('access_token=') ||
      hash.includes('refresh_token=') ||
      hash.includes('type=recovery') ||
      hash.includes('error=')
    ) {
      return true;
    }
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && /^sb-.*-auth-token/.test(key)) {
        return true;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}
