const ALLOWED_ORIGINS = new Set([
  'https://baric.app',
  'https://www.baric.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
]);

export function isOriginAllowed(origin: string | null): boolean {
  return Boolean(origin && ALLOWED_ORIGINS.has(origin));
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin');
  const headers: Record<string, string> = {
    Vary: 'Origin',
  };
  if (isOriginAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin!;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

export function jsonRes(
  request: Request,
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

type BoundedBytesResult =
  { ok: true; bytes: Uint8Array } | { ok: false; reason: 'too_large' | 'invalid' };

function mergeChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function readBoundedBytes(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<BoundedBytesResult> {
  if (!body) return Promise.resolve({ ok: false, reason: 'invalid' });
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  const pump = (): Promise<BoundedBytesResult> =>
    reader.read().then(
      ({ done, value }) => {
        if (done) {
          return { ok: true, bytes: mergeChunks(chunks, total) };
        }
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            return reader
              .cancel()
              .catch(() => {})
              .then(() => ({ ok: false as const, reason: 'too_large' as const }));
          }
          chunks.push(value);
        }
        return pump();
      },
      () => ({ ok: false as const, reason: 'invalid' as const }),
    );

  return pump();
}

export type BoundedJsonResult<T> =
  { ok: true; data: T } | { ok: false; reason: 'too_large' | 'invalid' };

export async function readBoundedJson<T extends Record<string, unknown>>(
  request: Request,
  maxBytes: number,
): Promise<BoundedJsonResult<T>> {
  const clHeader = request.headers.get('Content-Length');
  if (clHeader !== null) {
    const cl = Number(clHeader);
    if (!Number.isFinite(cl) || cl < 0) return { ok: false, reason: 'invalid' };
    if (cl > maxBytes) return { ok: false, reason: 'too_large' };
  }

  const raw = await readBoundedBytes(request.body, maxBytes);
  if (!raw.ok) return raw;
  if (raw.bytes.byteLength === 0) return { ok: false, reason: 'invalid' };

  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw.bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const raw = await readBoundedBytes(response.body, maxBytes);
  if (!raw.ok) return null;
  return new TextDecoder().decode(raw.bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyBearerSecret(provided: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const viewA = new Uint8Array(a);
  const viewB = new Uint8Array(b);
  if (viewA.length !== viewB.length) return false;
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) diff |= viewA[i] ^ viewB[i];
  return diff === 0;
}
