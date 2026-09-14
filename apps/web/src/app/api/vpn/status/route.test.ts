import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { findFirst, getStatus, listLocations, createVpnProvider } = vi.hoisted(() => ({
  findFirst: vi.fn(), getStatus: vi.fn(), listLocations: vi.fn(), createVpnProvider: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: { extractionConfig: { findFirst } } }));
vi.mock('@/lib/scraper/vpn', () => ({ createVpnProvider }));
import { GET } from './route';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('EXPRESSVPN_CODE', '');
  createVpnProvider.mockReturnValue({ getStatus, listLocations });
  getStatus.mockResolvedValue({ connected: false, currentLocation: null, currentCountry: null });
  listLocations.mockResolvedValue(['DE: Mullvad']);
});
afterEach(() => vi.unstubAllEnvs());

describe('VPN readiness', () => {
  it('enables Mullvad without an ExpressVPN activation code', async () => {
    findFirst.mockResolvedValue({ vpnProvider: 'mullvad', vpnActivationCode: null });
    expect((await (await GET()).json()).data).toEqual({ provider: 'mullvad', configured: true, sidecarRunning: true, ready: true });
    expect(createVpnProvider).toHaveBeenCalledWith('mullvad');
  });
  it('is not ready when the device has no available Mullvad exits', async () => {
    findFirst.mockResolvedValue({ vpnProvider: 'mullvad' });
    listLocations.mockResolvedValue([]);
    expect((await (await GET()).json()).data).toMatchObject({ sidecarRunning: true, ready: false });
  });
  it('is not ready when the bridge cannot verify daemon state', async () => {
    findFirst.mockResolvedValue({ vpnProvider: 'mullvad' });
    getStatus.mockRejectedValue(new Error('NeedsLogin'));
    expect((await (await GET()).json()).data).toMatchObject({ sidecarRunning: false, ready: false });
  });
  it('supports ExpressVPN activation through the environment', async () => {
    findFirst.mockResolvedValue({ vpnProvider: 'expressvpn' });
    vi.stubEnv('EXPRESSVPN_CODE', 'test-activation');
    expect((await (await GET()).json()).data).toMatchObject({ configured: true, ready: true });
    expect(createVpnProvider).toHaveBeenCalledWith('expressvpn');
    expect(listLocations).not.toHaveBeenCalled();
  });
  it.each([null, { vpnProvider: 'none' }, { vpnProvider: 'unsupported' }])('does not probe a disabled or unknown provider: %j', async config => {
    findFirst.mockResolvedValue(config);
    expect((await (await GET()).json()).data).toMatchObject({ configured: false, ready: false });
    expect(createVpnProvider).not.toHaveBeenCalled();
  });
});
