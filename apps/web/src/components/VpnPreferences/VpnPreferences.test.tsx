/** @vitest-environment jsdom */
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VpnPreferences } from './VpnPreferences';

afterEach(() => vi.unstubAllGlobals());

function Harness({ onStatus = vi.fn() }) {
  const [provider, setProvider] = useState('none');
  const [countries, setCountries] = useState<string[]>([]);
  return <VpnPreferences provider={provider} countries={countries} onProviderChange={setProvider} onCountriesChange={setCountries} onStatus={onStatus} />;
}

it('saves Mullvad and normalized countries without activation credentials, then checks readiness', async () => {
  const live = { provider: 'mullvad', configured: true, sidecarRunning: true, ready: true };
  const http = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: {} })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: live })));
  vi.stubGlobal('fetch', http);
  const onStatus = vi.fn();
  render(<Harness onStatus={onStatus} />);
  fireEvent.change(screen.getByLabelText('VPN provider'), { target: { value: 'mullvad' } });
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://tailscale.com/kb/1258/mullvad-exit-nodes');
  fireEvent.change(screen.getByLabelText(/Countries/), { target: { value: 'de, US, de' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save VPN settings' }));
  await waitFor(() => expect(onStatus).toHaveBeenCalledWith(live));
  expect(http).toHaveBeenCalledWith('/api/admin/config', expect.objectContaining({ body: JSON.stringify({ vpnProvider: 'mullvad', vpnCountries: ['DE', 'US'] }) }));
  expect(screen.getByRole('status')).toHaveTextContent('VPN configured');
});

it('reports unavailable Mullvad access after a successful save', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, data: { provider: 'mullvad', ready: false } }))));
  render(<Harness />);
  fireEvent.change(screen.getByLabelText('VPN provider'), { target: { value: 'mullvad' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save VPN settings' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Settings saved, but the VPN is unavailable'));
});

it('shows save errors and allows retrying', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Connection failed')));
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Save VPN settings' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Connection failed'));
  expect(screen.getByRole('button', { name: 'Save VPN settings' })).toBeEnabled();
});
