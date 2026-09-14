import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createTailscaleVpnBridge } from './tailscale-vpn-bridge.mjs';

const peer = (extra = {}) => ({
  ID: 'node-de', DNSName: 'de-fra-wg-001.mullvad.ts.net.', Online: true,
  ExitNodeOption: true, ExitNode: false, Location: { CountryCode: 'DE' },
  TailscaleIPs: ['100.64.0.1'], ...extra,
});

async function fixture(t, options = {}) {
  const state = { BackendState: 'Running', TUN: false, Peer: { de: peer() } };
  const calls = [];
  const command = async (file, args, signal) => {
    calls.push({ file, args });
    if (options.command) await options.command(file, args, signal, state);
    if (file === 'curl') return JSON.stringify(options.probe || { mullvad_exit_ip: true, ip: '185.213.155.1' });
    if (args[1] === 'status') return JSON.stringify(state);
    assert.equal(args[1], 'set');
    if (!options.ignoreSet) {
      const ip = args[2].slice('--exit-node='.length);
      for (const p of Object.values(state.Peer)) p.ExitNode = p.TailscaleIPs.includes(ip);
      const selected = Object.values(state.Peer).find(p => p.ExitNode);
      state.ExitNodeStatus = selected ? { ID: selected.ID, Online: true } : null;
    }
    return '';
  };
  const server = createTailscaleVpnBridge({ command, pollMs: 1, deadlineMs: options.deadlineMs || 1000 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const request = (path, method = 'GET', extra = {}) => fetch('http://127.0.0.1:' + server.address().port + path, { method, ...extra });
  return { state, calls, request };
}

test('discovers only available Mullvad exits, connects via proxy, and clears only the exit node', async t => {
  const { state, calls, request } = await fixture(t);
  state.Peer.other = peer({ ID: 'other', DNSName: 'home.tail123.ts.net' });
  state.Peer.offline = peer({ ID: 'offline', Online: false, Location: { CountryCode: 'US' } });
  assert.deepEqual(await (await request('/v1/locations')).json(), { locations: ['DE: Mullvad'] });
  assert.deepEqual(await (await request('/v1/status')).json(), { connected: false, currentLocation: null, currentCountry: null });
  assert.deepEqual(await (await request('/v1/connect/DE', 'POST')).json(), {
    success: true, connected: true, currentLocation: state.Peer.de.DNSName, currentCountry: 'DE', exitIp: '185.213.155.1',
  });
  assert.ok(calls.some(call => call.file === 'curl' && call.args.includes('socks5h://tailscale:1055') && call.args.includes('--noproxy')));
  assert.equal((await request('/v1/disconnect', 'POST')).status, 200);
  assert.equal(state.BackendState, 'Running');
  assert.equal(state.ExitNodeStatus, null);
  assert.ok(calls.some(call => call.args.includes('--exit-node=')));
  assert.ok(!calls.some(call => call.args.includes('down') || call.args.includes('logout')));
});

test('rejects unsupported countries and browser-origin commands without mutating', async t => {
  const { calls, request } = await fixture(t);
  assert.equal((await request('/v1/connect/ZZ', 'POST')).status, 502);
  assert.equal((await request('/v1/connect/DE', 'POST', { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await request('/v1/connect/DE;reboot', 'POST')).status, 404);
  assert.equal((await request('/v1/status')).status, 200);
  assert.ok(!calls.some(call => call.args[1] === 'set'));
});

test('does not claim disconnected when login, networking mode, or exit node status is invalid', async t => {
  const { state, request } = await fixture(t);
  for (const invalid of [
    { BackendState: 'NeedsLogin' }, { TUN: true }, { ExitNodeStatus: {} },
    { ExitNodeStatus: { ID: 'node-de', Online: false } },
  ]) {
    Object.assign(state, { BackendState: 'Running', TUN: false, ExitNodeStatus: null }, invalid);
    assert.equal((await request('/v1/status')).status, 502);
  }
});

test('latches a failed egress verification and refuses subsequent commands', async t => {
  const { request, calls } = await fixture(t, { probe: { mullvad_exit_ip: false, ip: '185.213.155.1' } });
  assert.equal((await request('/v1/connect/DE', 'POST')).status, 502);
  const count = calls.length;
  assert.equal((await request('/v1/disconnect', 'POST')).status, 503);
  assert.equal((await request('/v1/status')).status, 503);
  assert.equal(calls.length, count);
});

test('times out an unconfirmed switch and refuses cleanup', async t => {
  const { request } = await fixture(t, { ignoreSet: true, deadlineMs: 40 });
  assert.equal((await request('/v1/connect/DE', 'POST')).status, 502);
  assert.equal((await request('/v1/disconnect', 'POST')).status, 503);
});

test('serializes commands while a switch is in flight', async t => {
  let release;
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const { request } = await fixture(t, { command: async (file, args) => {
    if (args[1] === 'set') { started(); await blocked; }
  } });
  const connect = request('/v1/connect/DE', 'POST');
  await waiting;
  assert.equal((await request('/v1/disconnect', 'POST')).status, 409);
  release();
  assert.equal((await connect).status, 200);
});

test('rejects a successful probe if the selected node changes during verification', async t => {
  const { request } = await fixture(t, { command: async (file, args, signal, state) => {
    if (file === 'curl') state.ExitNodeStatus = null;
  } });
  assert.equal((await request('/v1/connect/DE', 'POST')).status, 502);
  assert.equal((await request('/v1/disconnect', 'POST')).status, 503);
});

test('keeps an interrupted command uncertain after the caller disconnects', async t => {
  let started;
  let aborted;
  const waiting = new Promise(resolve => { started = resolve; });
  const stopped = new Promise(resolve => { aborted = resolve; });
  const { request } = await fixture(t, { command: async (file, args, signal) => {
    if (args[1] !== 'set') return;
    started();
    await once(signal, 'abort');
    aborted();
    signal.throwIfAborted();
  } });
  const controller = new AbortController();
  const connect = request('/v1/connect/DE', 'POST', { signal: controller.signal }).catch(() => null);
  await waiting;
  controller.abort();
  await stopped;
  await connect;
  assert.equal((await request('/v1/disconnect', 'POST')).status, 503);
});
