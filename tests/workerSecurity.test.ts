import { describe, expect, it } from 'vitest';
import { geometryBbox, pointInGeometry } from '../worker/src/geo';
import {
  isPrivateOrForbiddenHost,
  isValidPushEndpoint,
  isValidPushKeys,
  isValidWebhookUrl,
  parseNdbcLatestObs,
  sanitizePlaces,
  sanitizeRules,
  sanitizeTelemetryPayload,
} from '../worker/src/index';
import { classifyWarningLevel, matchesWarningTier } from '../worker/src/pushCron';

describe('baric-api worker SSRF & input validation', () => {
  it('blocks private, localhost, IPv4, IPv6, and metadata hosts against SSRF', () => {
    expect(isPrivateOrForbiddenHost('localhost')).toBe(true);
    expect(isPrivateOrForbiddenHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrForbiddenHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrForbiddenHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrForbiddenHost('192.168.1.1')).toBe(true);
    expect(isPrivateOrForbiddenHost('[::1]')).toBe(true);
    expect(isPrivateOrForbiddenHost('service.internal')).toBe(true);
    expect(isPrivateOrForbiddenHost('fcm.googleapis.com')).toBe(false);
  });

  it('strictly allowlists recognized HTTPS browser Web Push endpoints', () => {
    expect(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isValidPushEndpoint('https://web.push.apple.com/Q1234567890')).toBe(true);
    expect(isValidPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(
      true,
    );

    // Reject HTTP, custom ports, credentials, unknown domains, and root-only paths
    expect(isValidPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isValidPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(isValidPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isValidPushEndpoint('https://evil.example.com/push/abc')).toBe(false);
    expect(isValidPushEndpoint('https://fcm.googleapis.com/')).toBe(false);
  });

  it('validates P-256 uncompressed public key (65B starting with 0x04) and 16B auth secret', () => {
    const validKeyBytes = new Uint8Array(65);
    validKeyBytes[0] = 0x04;
    const validP256dh = Buffer.from(validKeyBytes).toString('base64url');
    const validAuth = Buffer.from(new Uint8Array(16)).toString('base64url');

    expect(isValidPushKeys(validP256dh, validAuth)).toBe(true);

    const badPrefix = new Uint8Array(65);
    badPrefix[0] = 0x02;
    expect(isValidPushKeys(Buffer.from(badPrefix).toString('base64url'), validAuth)).toBe(false);
    expect(isValidPushKeys(validP256dh, 'short')).toBe(false);
  });

  it('sanitizes watched places (clamping count <= 6, deduping IDs, rejecting out-of-range coords)', () => {
    const raw = [
      { id: 'nyc', name: 'New York\x00\nCity', lat: 40.7128, lon: -74.006 },
      { id: 'nyc', name: 'Duplicate', lat: 40.7128, lon: -74.006 },
      { id: 'bad', name: 'Mars', lat: 95, lon: 0 },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `p${i}`,
        name: `Place ${i}`,
        lat: 35 + i * 0.1,
        lon: -90,
      })),
    ];

    const places = sanitizePlaces(raw);
    expect(places).toHaveLength(6);
    expect(places[0]).toEqual({
      id: 'nyc',
      name: 'New York City',
      lat: 40.713,
      lon: -74.006,
      muted: false,
    });
  });

  it('sanitizes push alert rules and falls back safely on malformed fields', () => {
    const clean = sanitizeRules({
      enabled: true,
      warningTier: 'bogus',
      precipMinIntensity: 'heavy',
      quietStartHour: 99,
      highWindThresholdKmh: 500,
    });
    expect(clean.warningTier).toBe('warnings');
    expect(clean.precipMinIntensity).toBe('heavy');
    expect(clean.quietStartHour).toBeGreaterThanOrEqual(0);
    expect(clean.quietStartHour).toBeLessThanOrEqual(23);
  });

  it('validates outbound webhook URLs against SSRF, HTTP, credentials, and non-443 ports', () => {
    expect(isValidWebhookUrl('https://hooks.slack.com/services/T000/B000/XXXX')).toBe(true);
    expect(isValidWebhookUrl('https://discord.com:443/api/webhooks/123/abc')).toBe(true);

    expect(isValidWebhookUrl('')).toBe(false);
    expect(isValidWebhookUrl('http://hooks.slack.com/services/T000')).toBe(false);
    expect(isValidWebhookUrl('https://user:pass@hooks.slack.com/services/T000')).toBe(false);
    expect(isValidWebhookUrl('https://hooks.slack.com:8443/services/T000')).toBe(false);
    expect(isValidWebhookUrl('https://127.0.0.1/webhook')).toBe(false);
    expect(isValidWebhookUrl('https://localhost/webhook')).toBe(false);
    expect(isValidWebhookUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isValidWebhookUrl('https://internal.local/webhook')).toBe(false);
    expect(isValidWebhookUrl('https://hooks.slack.com/services/a b')).toBe(false);
    expect(isValidWebhookUrl(`https://hooks.slack.com/${'a'.repeat(1020)}`)).toBe(false);
    expect(isValidWebhookUrl('not-a-url')).toBe(false);
  });

  it('sanitizes telemetry payloads with zero-PII redaction and kind allowlisting', () => {
    expect(
      sanitizeTelemetryPayload({
        kind: 'upstream_error',
        provider: 'open-meteo?secret=1\x00',
        message:
          'Failed at https://api.example.com/forecast?lat=40.7128&lon=-74.006 near 40.7128,-74.0060\nretry',
        appVersion: '1.2.3+build\x07!',
      }),
    ).toEqual({
      kind: 'upstream_error',
      provider: 'open-meteosecret1',
      message: 'Failed at https://api.example.com/forecast near <num>,<num> retry',
      appVersion: '1.2.3+build',
    });

    expect(
      sanitizeTelemetryPayload({
        kind: 'arbitrary_custom_kind',
        provider: '   ',
        message: '   ',
        appVersion: 123,
      }),
    ).toEqual({
      kind: 'unknown',
      provider: null,
      message: '',
      appVersion: 'unknown',
    });

    expect(sanitizeTelemetryPayload(null)).toEqual({
      kind: 'unknown',
      provider: null,
      message: '',
      appVersion: 'unknown',
    });
  });

  it('parses NOAA NDBC latest_obs.txt rows, handling missing MM fields, APD fallback, and bad rows', () => {
    const sample = [
      '#STN  LAT      LON    YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD  APD MWD  PRES  PTDY ATMP WTMP DEWP VIS TIDE',
      '#text deg      deg      yr mo dy hr mn degT  m/s   m/s    m  sec  sec degT  hPa   hPa degC degC degC  nmi   ft',
      '44025 40.251 -73.164 2026 12 26 18 50 240  11.5  14.2  2.35  MM   7.1 190 1013.4 +0.2  8.4 10.2  5.1  MM   MM',
      'ALSN6 40.457 -73.802 2026 12 26 18 40  MM    MM    MM    MM   MM    MM  MM    MM    MM   MM   MM   MM  MM   MM',
      'BADCOORD 95.00 -73.0 2026 12 26 18 40 180 5.0 6.0 1.0 5.0 4.0 180 1010 0 10 10 5 MM MM',
      'INVALID!ID 40.0 -73.0 2026 12 26 18 40 180 5.0 6.0 1.0 5.0 4.0 180 1010 0 10 10 5 MM MM',
      '41002 31.759 -74.936 xx 12 26 18 40 090 6.0 MM 1.20 8.0 6.5 110 1020.1 MM 19.5 22.1 MM MM MM',
    ].join('\n');

    const buoys = parseNdbcLatestObs(sample);
    expect(buoys).toHaveLength(2);
    expect(buoys[0]).toEqual({
      id: '44025',
      lat: 40.25,
      lon: -73.16,
      timeIso: '2026-12-26T18:50:00Z',
      wdir: 240,
      wspd: 11.5,
      gst: 14.2,
      wvht: 2.35,
      dpd: 7.1,
      mwd: 190,
      pres: 1013.4,
      atmp: 8.4,
      wtmp: 10.2,
    });
    expect(buoys[1]).toMatchObject({
      id: '41002',
      timeIso: '',
      dpd: 8,
      gst: null,
      wtmp: 22.1,
    });
  });

  it('evaluates pointInGeometry and geometryBbox for Polygon (with holes) and MultiPolygon', () => {
    const polygonWithHole = {
      type: 'Polygon',
      coordinates: [
        [
          [-80, 35],
          [-70, 35],
          [-70, 45],
          [-80, 45],
          [-80, 35],
        ],
        [
          [-76, 39],
          [-74, 39],
          [-74, 41],
          [-76, 41],
          [-76, 39],
        ],
      ],
    };

    expect(pointInGeometry(-72, 42, polygonWithHole)).toBe(true);
    expect(pointInGeometry(-75, 40, polygonWithHole)).toBe(false); // inside inner hole
    expect(pointInGeometry(-85, 40, polygonWithHole)).toBe(false); // outside outer ring
    expect(geometryBbox(polygonWithHole)).toEqual([35, 45, -80, -70]);

    const multiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [-100, 30],
            [-95, 30],
            [-95, 35],
            [-100, 35],
            [-100, 30],
          ],
        ],
        [
          [
            [-90, 40],
            [-85, 40],
            [-85, 45],
            [-90, 45],
            [-90, 40],
          ],
        ],
      ],
    };

    expect(pointInGeometry(-87, 42, multiPolygon)).toBe(true);
    expect(pointInGeometry(-92, 37, multiPolygon)).toBe(false);
    expect(geometryBbox(multiPolygon)).toEqual([30, 45, -100, -85]);

    expect(pointInGeometry(-75, 40, null)).toBe(false);
    expect(pointInGeometry(-75, 40, { type: 'Point', coordinates: [-75, 40] })).toBe(false);
    expect(geometryBbox({ type: 'Polygon', coordinates: [] })).toBeNull();
  });

  it('classifies NWS warning levels and filters against subscriber warning tiers', () => {
    expect(classifyWarningLevel('Tornado Warning', 'Severe')).toBe('extreme');
    expect(classifyWarningLevel('Flash Flood Emergency', 'Severe')).toBe('extreme');
    expect(classifyWarningLevel('Severe Thunderstorm Warning', 'Extreme')).toBe('extreme');
    expect(classifyWarningLevel('Severe Thunderstorm Warning', 'Severe')).toBe('warning');
    expect(classifyWarningLevel('Blizzard Watch', 'Moderate')).toBe('warning');
    expect(classifyWarningLevel('Ice Storm Watch', 'Moderate')).toBe('warning');
    expect(classifyWarningLevel('Wind Advisory', 'Minor')).toBe('advisory');

    expect(matchesWarningTier('extreme', 'extreme')).toBe(true);
    expect(matchesWarningTier('warning', 'extreme')).toBe(false);
    expect(matchesWarningTier('advisory', 'extreme')).toBe(false);

    expect(matchesWarningTier('extreme', 'warnings')).toBe(true);
    expect(matchesWarningTier('warning', 'warnings')).toBe(true);
    expect(matchesWarningTier('advisory', 'warnings')).toBe(false);

    expect(matchesWarningTier('extreme', 'all')).toBe(true);
    expect(matchesWarningTier('warning', 'all')).toBe(true);
    expect(matchesWarningTier('advisory', 'all')).toBe(true);
  });
});
