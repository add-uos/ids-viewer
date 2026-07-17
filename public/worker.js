/* global self */

// .ids parser running in a Web Worker.
// Message: { text, kind, source }  -> kind: 'pci' | 'usb', source: 'network' | 'local'
// Reply:  { ok:true, vendors, meta, kind, source }  or  { ok:false, error }
//
// Format (indentation levels):
//   0 tab:  <4hex>  <vendor_name>            -> vendor
//   1 tab:  \t<4hex>  <device_name>          -> device
//   2 tab (PCI):  \t\t<4hex> <4hex>  <name>  -> subsystem (subvendor subdevice)
//   2 tab (USB):  \t\t<2hex>  <name>          -> interface (single id)

const HEX = '[0-9a-fA-F]';

function extractMeta(text) {
  const meta = {};
  const head = text.slice(0, 2000);
  const v = head.match(/^#\s*Version:\s*(.+)$/im);
  const d = head.match(/^#\s*Date:\s*(.+)$/im);
  if (v) meta.version = v[1].trim();
  if (d) meta.date = d[1].trim();
  return meta;
}

function parseIds(text, kind, source) {
  const isUsb = kind === 'usb';
  const meta = extractMeta(text);

  const vendors = [];
  let curVendor = null;
  let curDevice = null;
  let deviceCount = 0;
  let subCount = 0;

  const vendorRe = new RegExp(`^(${HEX}{4})\\s{2,}(.*)$`);
  const devRe = new RegExp(`^\\t(${HEX}{4})\\s{2,}(.*)$`);
  // USB interface uses a 2-char hex; PCI subsystem uses two 4-char hex.
  const usbIfRe = new RegExp(`^\\t\\t(${HEX}{2})\\s{2,}(.*)$`);
  const pciSubRe = new RegExp(`^\\t\\t(${HEX}{4})\\s(${HEX}{4})\\s{2,}(.*)$`);

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const ch0 = line.charCodeAt(0);
    // skip comment / blank
    if (ch0 === 35 /* # */) continue;

    if (ch0 === 9 /* \t */) {
      // device or subsystem/interface
      if (line.charCodeAt(1) === 9) {
        // two tabs -> level 3
        if (!curDevice) continue;
        if (isUsb) {
          const m = line.match(usbIfRe);
          if (m) {
            curDevice.subsystems.push({ id: m[1].toLowerCase(), name: m[2].trim() });
            subCount++;
          }
        } else {
          const m = line.match(pciSubRe);
          if (m) {
            curDevice.subsystems.push({
              subvendor: m[1].toLowerCase(),
              subdevice: m[2].toLowerCase(),
              name: m[3].trim(),
            });
            subCount++;
          }
        }
        continue;
      }
      // one tab -> device
      const m = line.match(devRe);
      if (m && curVendor) {
        curDevice = {
          id: m[1].toLowerCase(),
          name: m[2].trim(),
          source: new Set([source]),
          subsystems: [],
        };
        curVendor.devices.push(curDevice);
        deviceCount++;
      }
      continue;
    }

    // top-level vendor
    const m = line.match(vendorRe);
    if (m) {
      curDevice = null;
      curVendor = {
        id: m[1].toLowerCase(),
        name: m[2].trim(),
        source: new Set([source]),
        devices: [],
      };
      vendors.push(curVendor);
    }
  }

  meta.count = { vendors: vendors.length, devices: deviceCount, sub: subCount };
  return { vendors, meta };
}

// Merge an incoming parsed payload into an existing base payload.
// Merges vendor by id, device by id (within vendor), subsystem by composite key.
function mergeInto(base, incoming) {
  const vendorMap = new Map(base.vendors.map((v) => [v.id, v]));
  for (const v of incoming.vendors) {
    let existing = vendorMap.get(v.id);
    if (!existing) {
      existing = { id: v.id, name: v.name, source: new Set(), devices: [] };
      vendorMap.set(v.id, existing);
      base.vendors.push(existing);
    }
    // prefer the first non-empty name; keep existing if present
    if ((!existing.name || existing.name === v.id) && v.name) existing.name = v.name;
    for (const src of v.source) existing.source.add(src);

    const devMap = new Map(existing.devices.map((d) => [d.id, d]));
    for (const d of v.devices) {
      let ed = devMap.get(d.id);
      if (!ed) {
        ed = { id: d.id, name: d.name, source: new Set(), subsystems: [] };
        devMap.set(d.id, ed);
        existing.devices.push(ed);
      }
      if ((!ed.name || ed.name === d.id) && d.name) ed.name = d.name;
      for (const src of d.source) ed.source.add(src);

      if (d.subsystems && d.subsystems.length) {
        const subKey = (s) =>
          s.subvendor ? `${s.subvendor}:${s.subdevice}` : `if:${s.id}`;
        const subMap = new Map(ed.subsystems.map((s) => [subKey(s), s]));
        for (const s of d.subsystems) {
          const k = subKey(s);
          if (!subMap.has(k)) {
            subMap.set(k, s);
            ed.subsystems.push(s);
          }
        }
      }
    }
  }
  // Recompute counts
  let dv = 0,
    ss = 0;
  for (const v of base.vendors) {
    dv += v.devices.length;
    for (const d of v.devices) ss += d.subsystems.length;
  }
  base.meta = base.meta || {};
  base.meta.count = { vendors: base.vendors.length, devices: dv, sub: ss };
  return base;
}

// Convert Sets to arrays for serialization.
function serialize(payload) {
  payload.vendors.forEach((v) => {
    v.source = [...v.source];
    v.devices.forEach((d) => {
      d.source = [...d.source];
    });
  });
  return payload;
}

self.onmessage = (e) => {
  const msg = e.data || {};
  const { id, op } = msg;

  try {
    if (op === 'parse') {
      const { text, kind, source } = msg;
      const payload = parseIds(text || '', kind || 'pci', source || 'network');
      self.postMessage({ id, ok: true, payload: serialize(payload) });
      return;
    }

    if (op === 'merge') {
      // msg.payloads: array of already-parsed (already-serialized) payloads
      // Re-hydrate Sets, merge, re-serialize.
      const payloads = msg.payloads || [];
      let base = { vendors: [], meta: {} };
      for (const p of payloads) {
        // hydrate source sets
        const hydrated = {
          vendors: p.vendors.map((v) => ({
            id: v.id,
            name: v.name,
            source: new Set(v.source || []),
            devices: (v.devices || []).map((d) => ({
              id: d.id,
              name: d.name,
              source: new Set(d.source || []),
              subsystems: d.subsystems || [],
            })),
          })),
          meta: p.meta || {},
        };
        base = mergeInto(base, hydrated);
      }
      self.postMessage({ id, ok: true, payload: serialize(base) });
      return;
    }

    self.postMessage({ id, ok: false, error: `Unknown op: ${op}` });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
