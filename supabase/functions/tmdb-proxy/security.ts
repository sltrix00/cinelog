export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PRODUCTION_ALLOWED_ORIGINS = ['https://sltrix00.github.io'] as const;

export const DEV_LOCAL_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://localhost:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
] as const;

export function resolveAllowedOrigins(rawEnv?: string): Set<string> {
  const trimmed = (rawEnv ?? '').trim();
  if (trimmed) {
    const parsed = trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length > 0) {
      return new Set(parsed);
    }
  }
  return new Set([...PRODUCTION_ALLOWED_ORIGINS, ...DEV_LOCAL_ORIGINS]);
}

export function getCorsContext(
  origin: string | null,
  allowedOrigins: Set<string>
): { allowed: boolean; headers: Record<string, string> } {
  if (!origin) {
    return {
      allowed: true,
      headers: {
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      },
    };
  }

  if (allowedOrigins.has(origin)) {
    return {
      allowed: true,
      headers: {
        'Access-Control-Allow-Origin': origin,
        Vary: 'Origin',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      },
    };
  }

  return {
    allowed: false,
    headers: { Vary: 'Origin' },
  };
}

function isValidIpToken(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return false;
  return /^[0-9a-fA-F:.]+$/.test(trimmed);
}

export function getClientIp(headers: Headers): string | null {
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp && isValidIpToken(cfIp)) return cfIp;

  const xRealIp = headers.get('x-real-ip')?.trim();
  if (xRealIp && isValidIpToken(xRealIp)) return xRealIp;

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first && isValidIpToken(first)) return first;
  }

  return null;
}

export function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function hasPostgrestIlikeWildcard(value: string): boolean {
  return value.includes('*');
}

function decodeBase64UrlSegment(segment: string): string | null {
  try {
    const padded = segment
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(segment.length / 4) * 4, '=');
    return atob(padded);
  } catch {
    return null;
  }
}

export function hasValidJwtClaimsPreview(token: string, nowMs = Date.now()): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const headerRaw = decodeBase64UrlSegment(parts[0]);
  const payloadRaw = decodeBase64UrlSegment(parts[1]);
  if (!headerRaw || !payloadRaw) return false;

  try {
    const header = JSON.parse(headerRaw) as Record<string, unknown>;
    const payload = JSON.parse(payloadRaw) as Record<string, unknown>;
    if (!header || typeof header !== 'object' || typeof header.alg !== 'string' || !header.alg.trim()) {
      return false;
    }
    if (!payload || typeof payload !== 'object') {
      return false;
    }
    if (typeof payload.sub !== 'string' || !UUID_REGEX.test(payload.sub)) {
      return false;
    }
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= nowMs - 5000) {
      return false;
    }
    if (payload.role !== undefined && payload.role !== 'authenticated') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
