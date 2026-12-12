/*!
 * cloud-db.js — SHA-256 helper + Cloud Database sync adapter (Firebase RTDB / Supabase REST).
 * Works cleanly on file://, http://, and https:// (GitHub Pages) with zero dependencies.
 */
(function (root) {
  'use strict';

  const CLOUD_CFG_KEY = 'kpi-cloud-config-v1';

  /* ---------------- Pure-JS SHA-256 (UTF-8) ---------------- */
  const K256 = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256(str) {
    const bytes = new TextEncoder().encode(String(str));
    const bitLen = bytes.length * 8;
    const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(padLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    for (let i = 0; i < padLen; i += 64) {
      for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
      for (let j = 16; j < 64; j++) {
        const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let j = 0; j < 64; j++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K256[j] + w[j]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  /* ---------------- Cloud Config ---------------- */
  function normalizeCfg(c) {
    const out = {
      provider: 'none',
      firebaseUrl: '',
      supabaseUrl: '',
      supabaseKey: ''
    };
    if (!c || typeof c !== 'object') return out;
    if (c.provider === 'firebase' || c.provider === 'supabase') out.provider = c.provider;
    out.firebaseUrl = String(c.firebaseUrl || '').trim().replace(/\/+$/, '');
    out.supabaseUrl = String(c.supabaseUrl || '').trim().replace(/\/+$/, '');
    out.supabaseKey = String(c.supabaseKey || '').trim();
    if (out.provider === 'firebase' && !out.firebaseUrl) out.provider = 'none';
    if (out.provider === 'supabase' && (!out.supabaseUrl || !out.supabaseKey)) out.provider = 'none';
    return out;
  }

  function getConfig() {
    let local = null;
    try {
      const raw = localStorage.getItem(CLOUD_CFG_KEY);
      if (raw) local = JSON.parse(raw);
    } catch (e) { /* ignore */ }
    const fileCfg = normalizeCfg(root.KPI_CLOUD_CONFIG);
    if (local) {
      const locCfg = normalizeCfg(local);
      if (locCfg.provider !== 'none') return locCfg;
    }
    return fileCfg;
  }

  function saveConfig(cfg) {
    const clean = normalizeCfg(cfg);
    try { localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(clean)); } catch (e) { /* ignore */ }
    return clean;
  }

  function isConfigured(cfg) {
    const c = cfg || getConfig();
    return c.provider === 'firebase' || c.provider === 'supabase';
  }

  /* ---------------- REST operations ---------------- */
  function safeKey(k) {
    return String(k).replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  async function fetchWithTimeout(url, opts, ms = 10000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    try {
      const res = await fetch(url, Object.assign({}, opts, ctrl ? { signal: ctrl.signal } : {}));
      return res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function get(key, cfgOverride) {
    const c = cfgOverride ? normalizeCfg(cfgOverride) : getConfig();
    if (!isConfigured(c)) return null;
    const k = safeKey(key);

    if (c.provider === 'firebase') {
      const res = await fetchWithTimeout(`${c.firebaseUrl}/kpi_tracker_v2/${encodeURIComponent(k)}.json`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
      return await res.json();
    }

    if (c.provider === 'supabase') {
      const res = await fetchWithTimeout(
        `${c.supabaseUrl}/rest/v1/kpi_store?key=eq.${encodeURIComponent(k)}&select=value`,
        {
          method: 'GET',
          headers: {
            apikey: c.supabaseKey,
            Authorization: `Bearer ${c.supabaseKey}`
          }
        }
      );
      if (!res.ok) throw new Error(`Supabase HTTP ${res.status}`);
      const rows = await res.json();
      return Array.isArray(rows) && rows.length ? rows[0].value : null;
    }
    return null;
  }

  async function set(key, value, cfgOverride) {
    const c = cfgOverride ? normalizeCfg(cfgOverride) : getConfig();
    if (!isConfigured(c)) return false;
    const k = safeKey(key);

    if (c.provider === 'firebase') {
      const res = await fetchWithTimeout(`${c.firebaseUrl}/kpi_tracker_v2/${encodeURIComponent(k)}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(value)
      });
      if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
      return true;
    }

    if (c.provider === 'supabase') {
      const res = await fetchWithTimeout(
        `${c.supabaseUrl}/rest/v1/kpi_store?on_conflict=key`,
        {
          method: 'POST',
          headers: {
            apikey: c.supabaseKey,
            Authorization: `Bearer ${c.supabaseKey}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal'
          },
          body: JSON.stringify({ key: k, value, updated_at: new Date().toISOString() })
        }
      );
      if (!res.ok) throw new Error(`Supabase HTTP ${res.status}`);
      return true;
    }
    return false;
  }

  async function testConnection(cfg) {
    const c = normalizeCfg(cfg);
    if (!isConfigured(c)) throw new Error('Vui lòng nhập đầy đủ thông tin kết nối');
    const ping = { ok: true, ts: Date.now() };
    await set('_healthcheck', ping, c);
    const back = await get('_healthcheck', c);
    if (!back || !back.ok) throw new Error('Không đọc lại được dữ liệu kiểm tra');
    return true;
  }

  function buildConfigFileContent(cfg) {
    const c = normalizeCfg(cfg);
    return `window.KPI_CLOUD_CONFIG = ${JSON.stringify(c, null, 2)};\n`;
  }

  const api = { sha256, getConfig, saveConfig, isConfigured, get, set, testConnection, buildConfigFileContent };
  root.CloudDB = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
