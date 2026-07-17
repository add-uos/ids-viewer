/* IDS Viewer — main client logic. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- State ----------
const state = {
  tab: 'pci',
  search: '',
  // parsed payloads per kind: array of already-parsed payloads (network + local)
  parsed: { pci: [], usb: [] },
  // merged combined payload per kind (result of worker merge)
  combined: { pci: null, usb: null },
  meta: { pci: null, usb: null },
  selectedVendor: null, // vendor id
  selectedDevice: null, // device id
  selected: new Set(), // "vid:did" keys
  onlyWithSub: false,
  // rendered-window state for device list
  deviceWindow: { rendered: 0, pageSize: 150, filtered: [] },
  vendorWindow: { rendered: 0, pageSize: 120, filtered: [] },
};

// ---------- Worker ----------
let worker;
const pending = new Map();
let reqId = 0;

function initWorker() {
  worker = new Worker('worker.js');
  worker.onmessage = (e) => {
    const msg = e.data || {};
    const cb = pending.get(msg.id);
    if (cb) {
      pending.delete(msg.id);
      cb(msg);
    }
  };
}

function workerCall(op, payload) {
  return new Promise((resolve) => {
    const id = ++reqId;
    pending.set(id, resolve);
    worker.postMessage({ id, op, ...payload });
  });
}

// ---------- Utils ----------
function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

// Highlight occurrences of query in text.
function highlight(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const isHex = /^[0-9a-f]+$/i.test(query);
  if (isHex) {
    const q = query.toLowerCase();
    const idx = String(text).toLowerCase().indexOf(q);
    if (idx < 0) return safe;
    // Re-do with escaped parts
    const t = escapeHtml(text);
    const li = t.toLowerCase().indexOf(q);
    if (li < 0) return t;
    return (
      t.slice(0, li) +
      '<mark>' +
      t.slice(li, li + q.length) +
      '</mark>' +
      t.slice(li + q.length)
    );
  }
  // name search: highlight case-insensitive substring
  const q = query.toLowerCase();
  const t = escapeHtml(text);
  const li = t.toLowerCase().indexOf(q);
  if (li < 0) return t;
  return t.slice(0, li) + '<mark>' + t.slice(li, li + q.length) + '</mark>' + t.slice(li + q.length);
}

function toast(msg, type = 'ok', ms = 2600) {
  const c = $('#toast-container');
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'err' ? ' err' : type === 'warn' ? ' warn' : '');
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .2s';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

function setStatus(text, kind = 'load') {
  $('#status-text').textContent = text;
  const dot = $('#status-dot');
  dot.className = 'dot dot-' + kind;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function refreshIcons() {
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}

// ---------- Theme ----------
function currentTheme() {
  return document.documentElement.getAttribute('data-theme') || 'dark';
}
function syncThemeIcon() {
  const icon = $('.theme-icon');
  if (!icon) return;
  // Show the icon for the mode we'll switch TO: dark -> sun (go light), light -> moon (go dark)
  const target = currentTheme() === 'light' ? 'moon' : 'sun';
  icon.setAttribute('data-lucide', target);
  refreshIcons();
}
function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem('ids-theme', next);
  } catch {}
  syncThemeIcon();
}

// ---------- Data loading ----------
async function fetchIds(kind) {
  const resp = await fetch(`/api/${kind}`, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const text = await resp.text();
  const source = resp.headers.get('X-Ids-Source') || 'network';
  const version = resp.headers.get('X-Ids-Version') || '';
  const date = resp.headers.get('X-Ids-Date') || '';
  const warning = resp.headers.get('X-Ids-Warning') || '';
  return { text, source, version, date, warning };
}

async function loadKind(kind) {
  setStatus(`Fetching ${kind.toUpperCase()} data…`, 'load');
  let text, source, version, date, warning;
  try {
    const r = await fetchIds(kind);
    text = r.text;
    source = r.source;
    version = r.version;
    date = r.date;
    warning = r.warning;
  } catch (err) {
    // Client-side fallback: fetch bundled local file directly.
    setStatus(`${kind.toUpperCase()} network failed, trying local…`, 'warn');
    try {
      const resp = await fetch(`/ids/${kind}.ids`, { cache: 'no-store' });
      text = await resp.text();
      source = 'local';
      version = '';
      date = '';
      warning = `Network fetch failed (${err.message}); using bundled local data.`;
    } catch (err2) {
      setStatus(`Failed to load ${kind.toUpperCase()} data: ${err2.message}`, 'err');
      toast(`Failed to load ${kind.toUpperCase()}: ${err2.message}`, 'err');
      return;
    }
  }

  state.meta[kind] = { source, version, date, warning };
  const parsed = await workerCall('parse', { text, kind, source });
  if (!parsed.ok) {
    setStatus(`Parse error (${kind}): ${parsed.error}`, 'err');
    toast(`Parse error for ${kind.toUpperCase()}: ${parsed.error}`, 'err');
    return;
  }

  // Replace network payload (always first), keep any local uploads.
  const locals = state.parsed[kind].filter((p) => p._sourceRole === 'local');
  state.parsed[kind] = [Object.assign(parsed.payload, { _sourceRole: 'network' }), ...locals];

  await recombine(kind);
  updateSourceChip(kind);
  if (state.tab === kind) {
    renderAll();
  }
  const c = state.combined[kind];
  setStatus(
    `${kind.toUpperCase()} loaded: ${c?.meta?.count?.vendors?.toLocaleString() || 0} vendors`,
    warning ? 'warn' : 'ok'
  );
}

async function recombine(kind) {
  const payloads = state.parsed[kind].map((p) => {
    const { _sourceRole, ...rest } = p;
    return rest;
  });
  const res = await workerCall('merge', { payloads });
  if (!res.ok) {
    toast(`Merge error: ${res.error}`, 'err');
    return;
  }
  state.combined[kind] = res.payload;
}

function updateSourceChip(kind) {
  const m = state.meta[kind];
  const chip = $(`#chip-${kind}`);
  if (!chip) return;
  if (!m) return;
  chip.classList.remove('hidden');
  const label = chip.querySelector(`[data-role="${kind}-label"]`);
  const ver = chip.querySelector(`[data-role="${kind}-version"]`);
  const icon = chip.querySelector('.icon');
  label.textContent = kind.toUpperCase();
  if (m.version) {
    ver.textContent = `v${m.version}`;
  } else if (m.date) {
    ver.textContent = m.date;
  } else {
    ver.textContent = '';
  }
  if (icon) {
    icon.setAttribute('data-lucide', m.source === 'network' ? 'globe' : 'hard-drive');
  }
  if (m.warning) {
    chip.title = m.warning;
    chip.style.borderColor = 'var(--warn)';
  } else {
    chip.title = '';
    chip.style.borderColor = '';
  }
  refreshIcons();
}

// ---------- Filtering ----------
function getData() {
  return state.combined[state.tab];
}

function isHex(q) {
  return /^[0-9a-f]+$/i.test(q);
}

// Classify the search intent.
//   { type: 'empty' }
//   { type: 'hex', q }                  single hex token -> prefix match
//   { type: 'compound', a, b }          two hex tokens (VID:PID, subvendor:subdevice,
//                                       or USB VID:PID) -> exact match
//   { type: 'name', q }                 free text
function parseQuery(query) {
  if (!query) return { type: 'empty' };
  const q = query.trim().toLowerCase();
  if (!q) return { type: 'empty' };

  // compound: "025e 8008", "025e:8008", "025e-8008", "025e/8008"
  const compound = q.match(/^([0-9a-f]{1,4})[\s:./-]+([0-9a-f]{1,4})$/i);
  if (compound) return { type: 'compound', a: compound[1], b: compound[2] };

  if (isHex(q)) return { type: 'hex', q };
  return { type: 'name', q };
}

// Whether a vendor holds a device matching a compound query.
// a/b are the two hex tokens. Match if:
//   - vendor.id == a && device.id == b            (VID:PID)
//   - subsystem subvendor == a && subdevice == b   (PCI subsystem) [pci]
//   - interface id == b when vendor.id == a         (USB)  -- USB interface id is 2 hex, so allow len>=1
function vendorMatchesCompound(v, a, b, isUsb) {
  return v.devices.some((d) => deviceMatchesCompound(v, d, a, b, isUsb));
}

function deviceMatchesCompound(v, d, a, b, isUsb) {
  // VID:PID exact
  if (v.id === a && d.id === b) return true;
  // PCI subsystem subvendor:subdevice exact
  if (!isUsb) {
    return d.subsystems.some((s) => s.subvendor && s.subvendor === a && s.subdevice === b);
  }
  // USB: VID:interface-id (b may be 1-2 hex)
  if (v.id === a) {
    return d.subsystems.some((s) => s.id && s.id === b.padStart(2, '0'));
  }
  return false;
}

// Returns filtered vendor list given current search.
function filterVendors(data, query) {
  if (!data) return [];
  const vendors = data.vendors || [];
  const intent = parseQuery(query);
  if (intent.type === 'empty') return vendors.slice();

  const isUsb = state.tab === 'usb';

  if (intent.type === 'compound') {
    const { a, b } = intent;
    const result = [];
    for (const v of vendors) {
      if (vendorMatchesCompound(v, a, b, isUsb)) result.push(v);
    }
    return result;
  }

  if (intent.type === 'hex') {
    const q = intent.q;
    const result = [];
    for (const v of vendors) {
      if (v.id.startsWith(q)) {
        result.push(v);
        continue;
      }
      if (q.length >= 3) {
        const devMatch = v.devices.some((d) => {
          if (d.id.startsWith(q)) return true;
          return d.subsystems.some((s) => {
            if (s.subvendor) return s.subvendor.startsWith(q) || s.subdevice.startsWith(q);
            return s.id && s.id.startsWith(q);
          });
        });
        if (devMatch) result.push(v);
      }
    }
    return result;
  }

  // name search
  const q = intent.q;
  const result = [];
  for (const v of vendors) {
    if (v.name.toLowerCase().includes(q)) {
      result.push(v);
      continue;
    }
    const devMatch = v.devices.some((d) => d.name.toLowerCase().includes(q));
    if (devMatch) result.push(v);
  }
  return result;
}

// Returns filtered device list for a vendor given search query.
function filterDevices(vendor, query) {
  if (!vendor) return [];
  const intent = parseQuery(query);
  const isUsb = state.tab === 'usb';

  return vendor.devices.filter((d) => {
    if (state.onlyWithSub && (!d.subsystems || d.subsystems.length === 0)) return false;
    if (intent.type === 'empty') return true;

    if (intent.type === 'compound') {
      return deviceMatchesCompound(vendor, d, intent.a, intent.b, isUsb);
    }

    if (intent.type === 'hex') {
      const q = intent.q;
      if (d.id.startsWith(q)) return true;
      if (d.name.toLowerCase().includes(q)) return true;
      return d.subsystems.some((s) => {
        if (s.subvendor) return s.subvendor.startsWith(q) || s.subdevice.startsWith(q);
        return s.id && s.id.startsWith(q);
      });
    }

    // name
    const q = intent.q;
    if (d.name.toLowerCase().includes(q)) return true;
    return d.subsystems.some((s) => s.name.toLowerCase().includes(q));
  });
}

// ---------- Rendering ----------
function renderVendorTree() {
  const container = $('#vendor-tree');
  const data = getData();
  if (!data) {
    container.innerHTML = skeletonHtml(8);
    return;
  }
  const filtered = filterVendors(data, state.search);
  state.vendorWindow.filtered = filtered;
  state.vendorWindow.rendered = 0;

  if (filtered.length === 0) {
    container.innerHTML = emptyHtml('search-x', 'No vendors match your search');
    refreshIcons();
    return;
  }

  container.innerHTML = '<div class="vendor-list"></div>';
  const list = container.querySelector('.vendor-list');
  appendVendors(list, 0);

  // scroll-load
  container.onscroll = () => {
    if (container.scrollTop + container.clientHeight > container.scrollHeight - 200) {
      appendVendors(list, state.vendorWindow.rendered);
    }
  };

  $('#match-info').textContent = `${filtered.length.toLocaleString()} vendor${filtered.length === 1 ? '' : 's'}`;
  refreshIcons();
}

function appendVendors(list, from) {
  const { filtered, pageSize } = state.vendorWindow;
  const to = Math.min(from + pageSize, filtered.length);
  const frag = document.createDocumentFragment();
  for (let i = from; i < to; i++) {
    const v = filtered[i];
    const active = v.id === state.selectedVendor ? ' active' : '';
    const div = document.createElement('div');
    div.className = 'vendor-item';
    div.innerHTML = `
      <div class="vendor-row${active}" data-vid="${escapeHtml(v.id)}">
        <i data-lucide="chevron-right" class="icon chevron"></i>
        <span class="id-text device-id" style="min-width:50px;color:var(--accent)">${escapeHtml(v.id)}</span>
        <span class="vendor-name">${highlight(v.name, state.search)}</span>
        <span class="count-badge">${v.devices.length}</span>
        ${sourceBadgesHtml(v.source)}
      </div>`;
    frag.appendChild(div);
  }
  list.appendChild(frag);
  state.vendorWindow.rendered = to;
  refreshIcons();
}

function renderDeviceList() {
  const container = $('#device-list');
  const data = getData();
  const vendor = data ? (data.vendors || []).find((v) => v.id === state.selectedVendor) : null;

  if (!vendor) {
    container.innerHTML = emptyHtml('mouse-pointer-click', 'Select a vendor to see its devices');
    refreshIcons();
    $('#device-list-title').textContent = 'Devices';
    $('#device-count').textContent = '';
    return;
  }

  const filtered = filterDevices(vendor, state.search);
  state.deviceWindow.filtered = filtered;
  state.deviceWindow.rendered = 0;

  $('#device-list-title').textContent = `${vendor.id} — ${vendor.name}`;
  $('#device-count').textContent = `${filtered.length.toLocaleString()} device${filtered.length === 1 ? '' : 's'}`;

  if (filtered.length === 0) {
    container.innerHTML = emptyHtml('search-x', 'No devices match');
    refreshIcons();
    return;
  }

  container.innerHTML = '<div class="device-list"></div>';
  const list = container.querySelector('.device-list');
  appendDevices(list, 0);
  container.onscroll = () => {
    if (container.scrollTop + container.clientHeight > container.scrollHeight - 200) {
      appendDevices(list, state.deviceWindow.rendered);
    }
  };
  refreshIcons();
}

function appendDevices(list, from) {
  const { filtered, pageSize } = state.deviceWindow;
  const to = Math.min(from + pageSize, filtered.length);
  const frag = document.createDocumentFragment();
  for (let i = from; i < to; i++) {
    const d = filtered[i];
    const key = `${state.selectedVendor}:${d.id}`;
    const checked = state.selected.has(key) ? 'checked' : '';
    const active = d.id === state.selectedDevice ? ' active' : '';
    const subN = d.subsystems.length;
    const subLabel = subN > 0 ? `${subN} sub` : '';
    const div = document.createElement('div');
    div.className = 'device-row' + active;
    div.setAttribute('data-did', escapeHtml(d.id));
    div.innerHTML = `
      <input type="checkbox" data-key="${escapeHtml(key)}" ${checked} class="dev-check" />
      <span class="id-text device-id">${highlight(d.id, state.search)}</span>
      <span class="device-name">${highlight(d.name, state.search)}</span>
      <span class="sub-count">${subLabel}</span>
      ${sourceBadgesHtml(d.source)}
      <button class="btn btn-sm btn-ghost copy-btn" data-copy="${escapeHtml(key)}" title="Copy VID:PID">
        <i data-lucide="copy" class="icon" style="width:14px;height:14px"></i>
      </button>`;
    frag.appendChild(div);
  }
  list.appendChild(frag);
  state.deviceWindow.rendered = to;
  refreshIcons();
}

function renderDetail() {
  const container = $('#detail-panel');
  const data = getData();
  const vendor = data ? (data.vendors || []).find((v) => v.id === state.selectedVendor) : null;
  const device =
    vendor && state.selectedDevice
      ? vendor.devices.find((d) => d.id === state.selectedDevice)
      : null;

  if (!device) {
    container.innerHTML = emptyHtml('component', 'Select a device to inspect its subsystems / interfaces');
    refreshIcons();
    return;
  }

  const isUsb = state.tab === 'usb';
  const idLabel = isUsb ? 'Interface' : 'Subsystem';
  const subRows = device.subsystems
    .map((s) => {
      if (s.subvendor) {
        return `<div class="sub-row">
            <span class="sub-id">${escapeHtml(s.subvendor)}:${escapeHtml(s.subdevice)}</span>
            <span class="text-[var(--text-muted)] text-[11px]">sub</span>
            <span>${escapeHtml(s.name)}</span>
          </div>`;
      }
      return `<div class="sub-row">
          <span class="sub-id">${escapeHtml(s.id || '')}</span>
          <span class="text-[var(--text-muted)] text-[11px]">if</span>
          <span>${escapeHtml(s.name)}</span>
        </div>`;
    })
    .join('');

  container.innerHTML = `
    <div class="detail-section">
      <div class="flex items-center gap-2 mb-1">
        <span class="id-text text-[var(--accent)] text-[16px] font-semibold">${escapeHtml(vendor.id)}:${escapeHtml(device.id)}</span>
        ${sourceBadgesHtml(device.source)}
        <button class="btn btn-sm btn-ghost ml-auto" data-copy="${escapeHtml(vendor.id + ':' + device.id)}" title="Copy VID:PID">
          <i data-lucide="copy" class="icon" style="width:14px;height:14px"></i>
        </button>
      </div>
      <div class="text-[13px] font-medium">${escapeHtml(device.name)}</div>
      <div class="text-[12px] text-[var(--text-muted)] mt-1">Vendor: ${escapeHtml(vendor.name)}</div>
    </div>
    <div class="detail-section">
      <div class="flex items-center justify-between mb-1">
        <h4>${idLabel} entries (${device.subsystems.length})</h4>
        <div class="search-wrap" style="width:150px">
          <i data-lucide="search" class="icon search-icon"></i>
          <input id="sub-search" class="search-input" type="text" placeholder="Filter…" autocomplete="off" />
        </div>
      </div>
      <div id="sub-list">${subRows}</div>
    </div>`;
  refreshIcons();

  // local filter on subsystems
  const subSearch = $('#sub-search');
  if (subSearch) {
    subSearch.addEventListener(
      'input',
      debounce((e) => {
        const q = e.target.value.toLowerCase();
        const rows = device.subsystems
          .filter((s) => {
            if (!q) return true;
            const hay = s.subvendor
              ? `${s.subvendor} ${s.subdevice} ${s.name}`.toLowerCase()
              : `${s.id} ${s.name}`.toLowerCase();
            return hay.includes(q);
          })
          .map((s) => {
            if (s.subvendor) {
              return `<div class="sub-row">
                <span class="sub-id">${escapeHtml(s.subvendor)}:${escapeHtml(s.subdevice)}</span>
                <span class="text-[var(--text-muted)] text-[11px]">sub</span>
                <span>${escapeHtml(s.name)}</span>
              </div>`;
            }
            return `<div class="sub-row">
              <span class="sub-id">${escapeHtml(s.id || '')}</span>
              <span class="text-[var(--text-muted)] text-[11px]">if</span>
              <span>${escapeHtml(s.name)}</span>
            </div>`;
          })
          .join('');
        const list = $('#sub-list');
        if (list) list.innerHTML = rows || '<div class="text-[var(--text-muted)] text-[12px] py-2">No matches</div>';
      }, 100)
    );
  }
}

function sourceBadgesHtml(source) {
  if (!source || !source.length) return '';
  const arr = Array.isArray(source) ? source : [source];
  const parts = arr.map((s) => {
    if (s === 'local')
      return `<span class="src-badge src-local" title="Local upload"><i data-lucide="hard-drive" class="icon"></i>local</span>`;
    return `<span class="src-badge src-net" title="Network"><i data-lucide="globe" class="icon"></i>net</span>`;
  });
  return parts.join('');
}

function emptyHtml(icon, text) {
  return `<div class="empty-state"><i data-lucide="${icon}" class="icon"></i><span>${escapeHtml(text)}</span></div>`;
}

function skeletonHtml(n) {
  return Array.from({ length: n }, () => '<div class="skeleton-line"></div>').join('');
}

function renderAll() {
  renderVendorTree();
  renderDeviceList();
  renderDetail();
  renderStatusStats();
}

function renderStatusStats() {
  const el = $('#status-stats');
  const data = getData();
  if (!data) {
    el.textContent = '';
    return;
  }
  const c = data.meta?.count || {};
  el.innerHTML = `
    <span><i data-lucide="building-2" class="icon" style="width:13px;height:13px;display:inline;vertical-align:-2px"></i> ${(
      c.vendors || 0
    ).toLocaleString()} vendors</span>
    <span><i data-lucide="hard-drive" class="icon" style="width:13px;height:13px;display:inline;vertical-align:-2px"></i> ${(
      c.devices || 0
    ).toLocaleString()} devices</span>`;
  refreshIcons();
}

// ---------- Event wiring ----------
function wireEvents() {
  // theme toggle
  $('#btn-theme').addEventListener('click', toggleTheme);
  syncThemeIcon();

  // tabs
  $$('.tab').forEach((t) =>
    t.addEventListener('click', () => {
      $$('.tab').forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      state.tab = t.dataset.tab;
      state.selectedVendor = null;
      state.selectedDevice = null;
      renderAll();
    })
  );

  // search
  const searchInput = $('#search-input');
  searchInput.addEventListener(
    'input',
    debounce((e) => {
      state.search = e.target.value.trim();
      $('#btn-clear-search').classList.toggle('hidden', !state.search);
      renderVendorTree();
      renderDeviceList();
    }, 120)
  );

  $('#btn-clear-search').addEventListener('click', () => {
    searchInput.value = '';
    state.search = '';
    $('#btn-clear-search').classList.add('hidden');
    renderVendorTree();
    renderDeviceList();
  });

  $('#only-with-sub').addEventListener('change', (e) => {
    state.onlyWithSub = e.target.checked;
    renderDeviceList();
  });

  // vendor tree click (event delegation)
  $('#vendor-tree').addEventListener('click', (e) => {
    const row = e.target.closest('.vendor-row');
    if (!row) return;
    const vid = row.dataset.vid;
    state.selectedVendor = vid;
    state.selectedDevice = null;
    renderVendorTree();
    renderDeviceList();
    renderDetail();
  });

  // device list click (delegation)
  $('#device-list').addEventListener('click', async (e) => {
    const check = e.target.closest('.dev-check');
    if (check) {
      const key = check.dataset.key;
      if (check.checked) state.selected.add(key);
      else state.selected.delete(key);
      return;
    }
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn && copyBtn.classList.contains('copy-btn')) {
      e.stopPropagation();
      const val = copyBtn.dataset.copy;
      if (await copyText(val)) toast(`Copied ${val}`);
      return;
    }
    const row = e.target.closest('.device-row');
    if (!row) return;
    state.selectedDevice = row.dataset.did;
    renderDeviceList();
    renderDetail();
  });

  // detail copy
  $('#detail-panel').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy]');
    if (!copyBtn) return;
    const val = copyBtn.dataset.copy;
    if (await copyText(val)) toast(`Copied ${val}`);
  });

  // refresh
  $('#btn-refresh').addEventListener('click', async () => {
    const btn = $('#btn-refresh');
    btn.disabled = true;
    setStatus('Forcing refresh…', 'load');
    try {
      await fetch('/api/refresh?force=1', { cache: 'no-store' });
      await loadKind('pci');
      await loadKind('usb');
      toast('Data refreshed');
    } catch (err) {
      toast('Refresh failed: ' + err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  // upload
  $('#btn-upload').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => {
    handleFiles([...e.target.files]);
    e.target.value = '';
  });

  // drag & drop
  const overlay = $('#drop-overlay');
  let dragCounter = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    dragCounter++;
    overlay.classList.add('show');
  });
  window.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) overlay.classList.remove('show');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragCounter = 0;
    overlay.classList.remove('show');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) handleFiles(files);
  });

  // export dropdown
  const dd = $('#export-dropdown');
  $('#btn-export').addEventListener('click', (e) => {
    e.stopPropagation();
    dd.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (!dd.contains(e.target)) dd.classList.remove('open');
  });
  dd.querySelectorAll('.dropdown-item').forEach((item) =>
    item.addEventListener('click', () => {
      dd.classList.remove('open');
      const type = item.dataset.export;
      if (type === 'csv') exportCSV();
      else if (type === 'json') exportJSON();
      else if (type === 'copy-selected') copySelected();
    })
  );
}

// ---------- Upload handling ----------
async function handleFiles(files) {
  for (const file of files) {
    try {
      const text = await file.text();
      const kind = detectKind(file.name, text);
      setStatus(`Parsing uploaded ${file.name}…`, 'load');
      const parsed = await workerCall('parse', { text, kind, source: 'local' });
      if (!parsed.ok) {
        toast(`Parse error: ${parsed.error}`, 'err');
        continue;
      }
      parsed.payload._sourceRole = 'local';
      state.parsed[kind].push(parsed.payload);
      await recombine(kind);
      toast(`Merged ${file.name} into ${kind.toUpperCase()} (${parsed.payload.meta?.count?.vendors || 0} vendors)`, 'ok');
      if (state.tab === kind) renderAll();
    } catch (err) {
      toast(`Upload failed: ${err.message}`, 'err');
    }
  }
  setStatus('Ready', state.meta[state.tab]?.warning ? 'warn' : 'ok');
}

function detectKind(name, text) {
  const n = name.toLowerCase();
  if (n.includes('usb')) return 'usb';
  if (n.includes('pci')) return 'pci';
  // heuristic from content: USB interface lines use 2-char hex at level 3
  const sample = text.slice(0, 60000);
  if (/\t\t[0-9a-f]{2} {2,}\S/.test(sample)) return 'usb';
  return 'pci';
}

// ---------- Export ----------
function currentFilteredRows() {
  const data = getData();
  if (!data) return [];
  const isUsb = state.tab === 'usb';
  const vendors = filterVendors(data, state.search);
  const rows = [];
  for (const v of vendors) {
    const devices = state.selectedVendor ? filterDevices(v, state.search) : v.devices;
    // If a vendor is selected, only that vendor's devices; otherwise all matching vendors' devices only when searching
    if (state.selectedVendor && v.id !== state.selectedVendor) continue;
    for (const d of devices) {
      const src = (Array.isArray(d.source) ? d.source : [d.source]).join('+');
      if (!d.subsystems.length) {
        rows.push({
          vendor_id: v.id,
          vendor_name: v.name,
          device_id: d.id,
          device_name: d.name,
          subvendor: '',
          subdevice: '',
          interface_id: '',
          subsystem_name: '',
          source: src,
        });
        continue;
      }
      for (const s of d.subsystems) {
        rows.push({
          vendor_id: v.id,
          vendor_name: v.name,
          device_id: d.id,
          device_name: d.name,
          subvendor: s.subvendor || '',
          subdevice: s.subdevice || '',
          interface_id: s.id || '',
          subsystem_name: s.name,
          source: src,
        });
      }
    }
  }
  return rows;
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportCSV() {
  const rows = currentFilteredRows();
  if (!rows.length) return toast('Nothing to export', 'warn');
  const cols = [
    'vendor_id',
    'vendor_name',
    'device_id',
    'device_name',
    'subvendor',
    'subdevice',
    'interface_id',
    'subsystem_name',
    'source',
  ];
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  download(`${state.tab}-ids-export.csv`, csv, 'text/csv');
  toast(`Exported ${rows.length} rows to CSV`);
}

function exportJSON() {
  const rows = currentFilteredRows();
  if (!rows.length) return toast('Nothing to export', 'warn');
  download(`${state.tab}-ids-export.json`, JSON.stringify(rows, null, 2), 'application/json');
  toast(`Exported ${rows.length} rows to JSON`);
}

async function copySelected() {
  if (!state.selected.size) return toast('No devices selected', 'warn');
  const list = [...state.selected].sort().join('\n');
  if (await copyText(list)) toast(`Copied ${state.selected.size} VID:PID entries`);
  else toast('Clipboard copy failed', 'err');
}

// ---------- Boot ----------
async function init() {
  initWorker();
  wireEvents();
  refreshIcons();
  setStatus('Initializing…', 'load');
  await Promise.all([loadKind('pci'), loadKind('usb')]);
  renderAll();
  setStatus('Ready', state.meta[state.tab]?.warning ? 'warn' : 'ok');
  if (state.meta.pci?.warning || state.meta.usb?.warning) {
    toast('Using local fallback data (network unavailable)', 'warn', 4000);
  }
}

init();
