import { isPrivateOrForbiddenHost } from './webpush';

export interface WatchedPlacePayload {
  id: string;
  name: string;
  lat: number;
  lon: number;
  muted?: boolean;
}

export interface PushRulesPayload {
  enabled: boolean;
  rainOnset: boolean;
  precipMinIntensity: 'any' | 'heavy';
  severeWarnings: boolean;
  warningTier: 'all' | 'warnings' | 'extreme';
  highWindThresholdKmh: number | null;
  freezeAlert: boolean;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  quietBypassExtreme: boolean;
}

const ALLOWED_TELEMETRY_KINDS = new Set([
  'js_error',
  'unhandled_rejection',
  'upstream_error',
  'webgl_error',
  'push_error',
  'unknown',
]);

export function stripControlChars(input: string): string {
  return input.replace(/[\x00-\x1f\x7f]+/g, ' ');
}

function sanitizeSinglePlace(item: unknown, seenIds: Set<string>): WatchedPlacePayload | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (typeof r.lat !== 'number' || typeof r.lon !== 'number') return null;
  const { lat, lon } = r;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 85 || Math.abs(lon) > 180) return null;

  const rawName = typeof r.name === 'string' ? r.name : 'Saved Place';
  const name = stripControlChars(rawName).trim().slice(0, 64) || 'Saved Place';
  const fallbackId = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const rawId = typeof r.id === 'string' ? r.id : fallbackId;
  const id = stripControlChars(rawId).trim().slice(0, 64) || fallbackId;
  if (seenIds.has(id)) return null;
  seenIds.add(id);

  return {
    id,
    name,
    lat: Math.round(lat * 1000) / 1000,
    lon: Math.round(lon * 1000) / 1000,
    muted: Boolean(r.muted),
  };
}

export function sanitizePlaces(raw: unknown): WatchedPlacePayload[] {
  if (!Array.isArray(raw)) return [];
  const out: WatchedPlacePayload[] = [];
  const seenIds = new Set<string>();
  const scanLimit = Math.min(raw.length, 32);
  for (let i = 0; i < scanLimit; i++) {
    const place = sanitizeSinglePlace(raw[i], seenIds);
    if (!place) continue;
    out.push(place);
    if (out.length >= 6) break;
  }
  return out;
}

function clampHour(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(23, Math.floor(raw)));
}

export function sanitizeRules(raw: unknown): PushRulesPayload {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const tier =
    r.warningTier === 'all' || r.warningTier === 'warnings' || r.warningTier === 'extreme'
      ? r.warningTier
      : 'warnings';
  const precipMin = r.precipMinIntensity === 'heavy' ? 'heavy' : 'any';
  const wind =
    r.highWindThresholdKmh === 48 || r.highWindThresholdKmh === 64 || r.highWindThresholdKmh === 80
      ? r.highWindThresholdKmh
      : null;

  return {
    enabled: r.enabled !== false,
    rainOnset: r.rainOnset !== false,
    precipMinIntensity: precipMin,
    severeWarnings: r.severeWarnings !== false,
    warningTier: tier,
    highWindThresholdKmh: wind,
    freezeAlert: Boolean(r.freezeAlert),
    quietHoursEnabled: Boolean(r.quietHoursEnabled),
    quietStartHour: clampHour(r.quietStartHour, 22),
    quietEndHour: clampHour(r.quietEndHour, 7),
    quietBypassExtreme: r.quietBypassExtreme !== false,
  };
}

export function sanitizeTelemetryPayload(raw: unknown): {
  kind: string;
  provider: string | null;
  message: string;
  appVersion: string;
} {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawKind = typeof body.kind === 'string' ? body.kind.trim().slice(0, 48) : 'unknown';
  const kind = ALLOWED_TELEMETRY_KINDS.has(rawKind) ? rawKind : 'unknown';
  const rawProvider =
    typeof body.provider === 'string'
      ? stripControlChars(body.provider)
          .replace(/[^a-zA-Z0-9._/-]/g, '')
          .slice(0, 48)
      : '';
  const provider = rawProvider || null;
  // Strip control chars, query strings, and coordinate-like decimals for strict zero-PII hygiene
  const rawMessage = typeof body.message === 'string' ? body.message : '';
  const message = stripControlChars(rawMessage)
    .replace(/\?[^\s]*/g, '')
    .replace(/-?\d{1,3}\.\d{3,}/g, '<num>')
    .trim()
    .slice(0, 240);
  const rawVersion =
    typeof body.appVersion === 'string'
      ? stripControlChars(body.appVersion)
          .replace(/[^a-zA-Z0-9._+-]/g, '')
          .slice(0, 32)
      : '';
  const appVersion = rawVersion || 'unknown';
  return { kind, provider, message, appVersion };
}

export function isValidWebhookUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl.length > 1024 || /[\s\x00-\x1f\x7f]/.test(rawUrl)) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port !== '' && u.port !== '443') return false;
    return !isPrivateOrForbiddenHost(u.hostname);
  } catch {
    return false;
  }
}

export function isQuietLocalHour(rules: PushRulesPayload, tzOffsetMin: number): boolean {
  if (!rules.quietHoursEnabled) return false;
  // JS Date.getTimezoneOffset() returns UTC - local in minutes (e.g. EST = +300)
  const localMs = Date.now() - tzOffsetMin * 60_000;
  const hr = new Date(localMs).getUTCHours();
  const { quietStartHour: start, quietEndHour: end } = rules;
  if (start === end) return false;
  if (start < end) return hr >= start && hr < end;
  return hr >= start || hr < end;
}
