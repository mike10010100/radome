import { describe, expect, it } from 'vitest';
import {
  isPrivateOrForbiddenHost,
  isValidPushEndpoint,
  isValidPushKeys,
  sanitizePlaces,
  sanitizeRules,
} from '../worker/src/index';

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
});
