import { describe, expect, it } from 'vitest';
import {
  escapeIlikePattern,
  getClientIp,
  getCorsContext,
  hasPostgrestIlikeWildcard,
  hasValidJwtClaimsPreview,
  resolveAllowedOrigins,
} from '../../supabase/functions/tmdb-proxy/security';

function makeFakeJwt(header: Record<string, unknown>, payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${encode(header)}.${encode(payload)}.signature-placeholder`;
}

describe('tmdb-proxy security helpers', () => {
  it('resolves strict CORS origins when ALLOWED_CORS_ORIGINS is explicitly configured', () => {
    const strict = resolveAllowedOrigins('https://sltrix00.github.io');
    expect(strict.has('https://sltrix00.github.io')).toBe(true);
    expect(strict.has('http://localhost:5173')).toBe(false);

    const fallback = resolveAllowedOrigins('');
    expect(fallback.has('https://sltrix00.github.io')).toBe(true);
    expect(fallback.has('http://localhost:5173')).toBe(true);
  });

  it('validates CORS origins and includes Vary: Origin', () => {
    const allowed = resolveAllowedOrigins('https://sltrix00.github.io');

    const ok = getCorsContext('https://sltrix00.github.io', allowed);
    expect(ok.allowed).toBe(true);
    expect(ok.headers['Access-Control-Allow-Origin']).toBe('https://sltrix00.github.io');
    expect(ok.headers.Vary).toBe('Origin');

    const blocked = getCorsContext('https://evil.example', allowed);
    expect(blocked.allowed).toBe(false);
    expect(blocked.headers['Access-Control-Allow-Origin']).toBeUndefined();
    expect(blocked.headers.Vary).toBe('Origin');

    const noOrigin = getCorsContext(null, allowed);
    expect(noOrigin.allowed).toBe(true);
  });

  it('extracts client IP safely and returns null when headers are absent', () => {
    const emptyHeaders = new Headers();
    expect(getClientIp(emptyHeaders)).toBeNull();

    const cfHeaders = new Headers({
      'cf-connecting-ip': '203.0.113.10',
      'x-forwarded-for': '198.51.100.1, 10.0.0.1',
    });
    expect(getClientIp(cfHeaders)).toBe('203.0.113.10');

    const xffHeaders = new Headers({
      'x-forwarded-for': '198.51.100.7, 10.0.0.1',
    });
    expect(getClientIp(xffHeaders)).toBe('198.51.100.7');

    const bogusHeaders = new Headers({
      'x-forwarded-for': 'not an ip <script>',
    });
    expect(getClientIp(bogusHeaders)).toBeNull();
  });

  it('escapes SQL LIKE patterns and detects PostgREST * wildcards', () => {
    expect(escapeIlikePattern('100%_real\\test')).toBe('100\\%\\_real\\\\test');
    expect(hasPostgrestIlikeWildcard('M*A*S*H')).toBe(true);
    expect(hasPostgrestIlikeWildcard('Stalker')).toBe(false);
  });

  it('validates JWT claims preview before hitting Supabase Auth', () => {
    const now = 1_800_000_000_000;
    const valid = makeFakeJwt(
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: '11111111-2222-4333-8444-555555555555',
        role: 'authenticated',
        exp: Math.floor(now / 1000) + 300,
      }
    );
    expect(hasValidJwtClaimsPreview(valid, now)).toBe(true);

    const expired = makeFakeJwt(
      { alg: 'HS256' },
      {
        sub: '11111111-2222-4333-8444-555555555555',
        role: 'authenticated',
        exp: Math.floor(now / 1000) - 60,
      }
    );
    expect(hasValidJwtClaimsPreview(expired, now)).toBe(false);

    const anonRole = makeFakeJwt(
      { alg: 'HS256' },
      {
        sub: '11111111-2222-4333-8444-555555555555',
        role: 'anon',
        exp: Math.floor(now / 1000) + 300,
      }
    );
    expect(hasValidJwtClaimsPreview(anonRole, now)).toBe(false);

    expect(hasValidJwtClaimsPreview('not-a-jwt', now)).toBe(false);
  });
});
