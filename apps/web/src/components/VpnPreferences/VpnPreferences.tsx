'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import styles from './VpnPreferences.module.css';

export interface VpnLiveStatus { provider: string; configured: boolean; sidecarRunning: boolean; ready: boolean }

interface Props {
  provider: string;
  countries: string[];
  onCountriesChange: (countries: string[]) => void;
  onProviderChange: (provider: string) => void;
  onStatus: (status: VpnLiveStatus) => void;
}

export function VpnPreferences({ provider, countries, onCountriesChange, onProviderChange, onStatus }: Props) {
  const t = useTranslations('Settings.vpn');
  const [text, setText] = useState(countries.join(', '));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  async function save() {
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch('/api/admin/config', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vpnProvider: provider, vpnCountries: countries }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || t('saveFailed'));
      setMessage(t('configured'));
      const live = await fetch('/api/vpn/status').then(response => response.json());
      if (live.ok) {
        onStatus(live.data);
        if (provider !== 'none' && !live.data.ready) setMessage(t('savedUnavailable'));
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : t('saveFailed')); }
    finally { setSaving(false); }
  }

  return <div className={styles.root}>
    {provider === 'mullvad' && <p>
      {t.rich('mullvadSetup', { link: chunks => <a href="https://tailscale.com/kb/1258/mullvad-exit-nodes" target="_blank" rel="noopener noreferrer">{chunks}</a> })}
    </p>}
    <label className={styles.label} htmlFor="vpn-provider">{t('provider')}</label>
    <select id="vpn-provider" className={styles.input} value={provider} onChange={event => onProviderChange(event.target.value)}>
      <option value="none">{t('disabled')}</option>
      <option value="expressvpn">ExpressVPN</option>
      <option value="mullvad">Mullvad (Tailscale)</option>
    </select>
    <label className={styles.label} htmlFor="vpn-countries">{t('countries')}</label>
    <input id="vpn-countries" className={styles.input} value={text} placeholder="US, DE, GB" onChange={event => {
      setText(event.target.value);
      onCountriesChange([...new Set(event.target.value.toUpperCase().split(',').map(code => code.trim()).filter(Boolean))]);
    }} />
    <button type="button" className={styles.save} disabled={saving} onClick={save}>{saving ? t('saving') : t('saveSettings')}</button>
    <p role="status">{message}</p>
  </div>;
}
