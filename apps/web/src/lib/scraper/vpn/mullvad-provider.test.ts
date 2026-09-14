import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MullvadVpnProvider } from './mullvad-provider';
import { createVpnProvider } from './index';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('geoip-lite', () => ({ default: { lookup } }));
const http = vi.fn();
const disconnected = { connected: false, currentLocation: null, currentCountry: null };
const connected = { connected: true, currentLocation: 'de-fra-wg-001.mullvad.ts.net', currentCountry: 'DE' };
const response = (value: unknown) => new Response(JSON.stringify(value));
const responses = (...values: unknown[]) => values.forEach(value => http.mockResolvedValueOnce(response(value)));
let provider: MullvadVpnProvider;

beforeEach(() => {
  vi.stubEnv('TAILSCALE_VPN_API_URL', 'http://tailscale.test:8000');
  vi.stubEnv('TAILSCALE_VPN_SOCKS_URL', 'socks5://tailscale.test:1055');
  vi.stubGlobal('fetch', http);
  lookup.mockReturnValue({ country: 'DE' });
  provider = new MullvadVpnProvider();
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Mullvad via Tailscale', () => {
  it('selects the provider and captures an isolated proxy configuration', async () => {
    expect(createVpnProvider('mullvad')).toBeInstanceOf(MullvadVpnProvider);
    vi.stubEnv('TAILSCALE_VPN_API_URL', 'http://replacement.test');
    vi.stubEnv('TAILSCALE_VPN_SOCKS_URL', '');
    responses(disconnected);
    await expect(provider.getStatus()).resolves.toEqual(disconnected);
    expect(provider.getProxyUrl()).toBe('socks5://tailscale.test:1055');
    expect(provider.isSystemWide()).toBe(false);
    expect(http).toHaveBeenCalledWith('http://tailscale.test:8000/v1/status', expect.objectContaining({ redirect: 'error', cache: 'no-store' }));
    expect(new MullvadVpnProvider().getProxyUrl()).toBe('socks5://tailscale:1055');
  });
  it('verifies the observed exit country before permitting a scrape', async () => {
    responses({ locations: ['DE: Mullvad'] }, { success: true, ...connected, exitIp: '185.213.155.1' });
    await expect(provider.connect('de')).resolves.toBe(true);
    expect(http).toHaveBeenCalledWith('http://tailscale.test:8000/v1/connect/DE', expect.objectContaining({ method: 'POST' }));
    expect(lookup).toHaveBeenCalledWith('185.213.155.1');
  });
  it.each(['US', undefined])('rejects a mismatching or unknown exit country: %s', async country => {
    lookup.mockReturnValue(country ? { country } : null);
    responses({ locations: ['DE: Mullvad'] }, { success: true, ...connected, exitIp: '185.213.155.1' });
    await expect(provider.connect('DE')).rejects.toThrow(/exit country/);
  });
  it('returns unavailable for an absent country without sending a mutation', async () => {
    responses({ locations: ['DE: Mullvad'] });
    await expect(provider.connect('US')).resolves.toBe(false);
    expect(http).toHaveBeenCalledTimes(1);
    await expect(provider.connect('DE/../../disconnect')).resolves.toBe(false);
    expect(http).toHaveBeenCalledTimes(1);
  });
  it.each([
    {}, { connected: 'false' }, { ...disconnected, currentCountry: 'DE' },
    { ...connected, currentLocation: null }, { ...connected, currentCountry: 'Germany' },
  ])('rejects malformed status: %j', async value => {
    responses(value);
    await expect(provider.getStatus()).rejects.toThrow(/status/);
  });
  it.each([
    { success: false, ...connected, exitIp: '185.213.155.1' },
    { success: true, ...disconnected, exitIp: '185.213.155.1' },
    { success: true, ...connected, currentCountry: 'US', exitIp: '185.213.155.1' },
    { success: true, ...connected, exitIp: 'invalid' },
  ])('rejects unverified connection acknowledgement: %j', async value => {
    responses({ locations: ['DE: Mullvad'] }, value);
    await expect(provider.connect('DE')).rejects.toThrow(/not verified/);
  });
  it('requires an acknowledged and observed disconnection', async () => {
    responses({ success: true, ...disconnected }, { success: true, ...connected }, disconnected);
    await expect(provider.disconnect()).resolves.toBeUndefined();
    await expect(provider.disconnect()).rejects.toThrow(/disconnection/);
    await expect(provider.disconnect()).rejects.toThrow(/disconnection/);
  });
  it('surfaces an unavailable bridge instead of reporting direct traffic', async () => {
    http.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    await expect(provider.getStatus()).rejects.toThrow('503');
    http.mockRejectedValueOnce(new Error('network failure'));
    await expect(provider.getStatus()).rejects.toThrow('network failure');
  });
  it('rejects unbounded or invalid location responses', async () => {
    http.mockResolvedValueOnce(new Response('x'.repeat(65_537)));
    await expect(provider.getStatus()).rejects.toThrow(/large/);
    responses({ locations: ['Germany'] });
    await expect(provider.listLocations()).rejects.toThrow(/locations/);
  });
});
