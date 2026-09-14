import { apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/prisma';
import { createVpnProvider } from '@/lib/scraper/vpn';

export async function GET() {
  const config = await prisma.extractionConfig.findFirst({ where: { id: 'singleton' } });

  const vpnProvider = config?.vpnProvider ?? 'none';
  const hasActivationCode = !!config?.vpnActivationCode || !!process.env.EXPRESSVPN_CODE;
  const isConfigured = vpnProvider === 'mullvad' || (vpnProvider === 'expressvpn' && hasActivationCode);

  // Check if the sidecar is reachable
  let sidecarReachable = false;
  let hasLocations = true;
  if (isConfigured) {
    try {
      const provider = createVpnProvider(vpnProvider === 'mullvad' ? 'mullvad' : 'expressvpn');
      await provider.getStatus();
      sidecarReachable = true;
      if (vpnProvider === 'mullvad') hasLocations = (await provider.listLocations()).length > 0;
    } catch {
      hasLocations = false;
    }
  }

  return apiSuccess({
    provider: vpnProvider,
    configured: isConfigured,
    sidecarRunning: sidecarReachable,
    ready: isConfigured && sidecarReachable && hasLocations,
  });
}
