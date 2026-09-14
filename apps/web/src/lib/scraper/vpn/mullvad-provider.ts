import { isIP } from 'node:net';
import type { VpnProvider, VpnStatus } from './types';
import { tailscaleVpnConfig } from './tailscale-config';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Tailscale VPN response');
  return value as Record<string, unknown>;
}

function statusFrom(raw: Record<string, unknown>): VpnStatus {
  if (typeof raw.connected !== 'boolean'
    || (raw.connected ? typeof raw.currentLocation !== 'string' || !raw.currentLocation
      || typeof raw.currentCountry !== 'string' || !/^[A-Z]{2}$/.test(raw.currentCountry)
      : raw.currentLocation !== null || raw.currentCountry !== null)) throw new Error('Unverified Tailscale VPN status');
  return { connected: raw.connected, currentLocation: raw.currentLocation as string | null, currentCountry: raw.currentCountry as string | null };
}

/** Controls a dedicated userspace Tailscale daemon, never the host's tailnet. */
export class MullvadVpnProvider implements VpnProvider {
  readonly type = 'mullvad' as const;
  constructor(private readonly config = tailscaleVpnConfig()) {}
  getProxyUrl(): string { return this.config.proxyUrl; }
  isSystemWide(): boolean { return false; }

  private async request(path: string, method = 'GET'): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(method === 'GET' ? 10_000 : 55_000);
    const response = await fetch(this.config.apiUrl + path, { method, signal, redirect: 'error', cache: 'no-store' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Tailscale VPN returned HTTP ' + response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty Tailscale VPN response');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        if (size > 65_536) throw new Error('Tailscale VPN response is too large');
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }

  async getStatus(): Promise<VpnStatus> { return statusFrom(await this.request('/v1/status')); }

  async listLocations(): Promise<string[]> {
    const { locations } = await this.request('/v1/locations');
    if (!Array.isArray(locations) || locations.some(value => typeof value !== 'string' || !/^[A-Z]{2}: .{1,200}$/.test(value))) {
      throw new Error('Invalid Mullvad locations');
    }
    return locations;
  }

  async connect(countryCode: string): Promise<boolean> {
    const country = countryCode.toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) return false;
    if (!(await this.listLocations()).some(location => location.startsWith(country + ': '))) return false;
    const raw = await this.request('/v1/connect/' + country, 'POST');
    const status = statusFrom(raw);
    if (raw.success !== true || !status.connected || status.currentCountry !== country
      || typeof raw.exitIp !== 'string' || !isIP(raw.exitIp)) throw new Error('Mullvad connection is not verified');
    const { default: geoip } = await import(/* webpackIgnore: true */ 'geoip-lite');
    if (geoip.lookup(raw.exitIp)?.country !== country) throw new Error('Mullvad exit country does not match ' + country);
    return true;
  }

  async disconnect(): Promise<void> {
    const raw = await this.request('/v1/disconnect', 'POST');
    if (raw.success !== true || statusFrom(raw).connected) throw new Error('Mullvad disconnection is not verified');
  }
}
