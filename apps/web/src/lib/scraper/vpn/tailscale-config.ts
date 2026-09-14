/** Keep provider instances and the admission topology fingerprint aligned. */
export function tailscaleVpnConfig() {
  return {
    apiUrl: process.env.TAILSCALE_VPN_API_URL || 'http://tailscale-vpn:8000',
    proxyUrl: process.env.TAILSCALE_VPN_SOCKS_URL || 'socks5://tailscale:1055',
  };
}
