// The tests' tools: a relay on 127.0.0.1 with a test resolver and dialer,
// a Wisp client (Node's WebSocket, which may set Origin and
// Fly-Client-IP), a raw WebSocket client (frames by hand, reading paused
// at will), hosts that stand in for the registry, and a host socket
// whose writes complete only when the test says.
import crypto from "node:crypto";
import { EventEmitter, once } from "node:events";
import net from "node:net";
import { createRelay } from "../wisp-relay.mjs";

export const ORIGIN = "https://try.libfluffy.so";
export const GHCR = "140.82.112.33";        // ghcr.io's address, as the test resolver has it
export const CDN = "185.199.108.154";       // pkg-containers.githubusercontent.com's
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Everything a test opened, closed by cleanup() (each file's after()), so
// that a failing test leaves nothing running.
const opened = new Set();
export function cleanup() {
  for (const close of opened) { try { close(); } catch {} }
  opened.clear();
}

// A relay; `hosts` maps an address the resolver gave to the local port
// that stands in for it (dial connects there).
export async function relay({ names, hosts = {}, dial, ...opts } = {}) {
  const logs = [];
  const table = names ?? { "ghcr.io": [GHCR], "pkg-containers.githubusercontent.com": [CDN] };
  const dialed = [];
  const server = createRelay({
    resolve: async (name) => { if (!(name in table)) throw new Error("ENOTFOUND"); return typeof table[name] === "function" ? table[name]() : table[name]; },
    dial: dial ?? ((address, port) => {
      dialed.push(`${address}:${port}`);
      return net.connect({ host: "127.0.0.1", port: hosts[address] ?? 1 });
    }),
    log: (m) => logs.push(m),
    ...opts,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  opened.add(() => { server.stop(); server.closeAllConnections?.(); });
  return { server, port, url: `ws://127.0.0.1:${port}/`, logs, dialed,
    close: async () => { server.stop(); server.closeAllConnections?.(); await sleep(10); } };
}

const packet = (type, id, payload = Buffer.alloc(0)) => {
  const b = Buffer.alloc(5 + payload.length);
  b[0] = type; b.writeUInt32LE(id, 1); Buffer.from(payload).copy(b, 5);
  return b;
};
export const connectBody = (type, port, host) => {
  const h = Buffer.from(host);
  const b = Buffer.alloc(3 + h.length);
  b[0] = type; b.writeUInt16LE(port, 1); h.copy(b, 3);
  return b;
};

// A Wisp client over Node's WebSocket: packets by stream, as the server
// sends them.
export async function wisp(url, { origin = ORIGIN, ip = "198.51.100.7", headers } = {}) {
  const h = headers ?? { ...(origin != null ? { Origin: origin } : {}), ...(ip != null ? { "Fly-Client-IP": ip } : {}) };
  const ws = new WebSocket(url, { headers: h });
  ws.binaryType = "arraybuffer";
  const ev = new EventEmitter();
  const got = new Map();   // stream -> { data: [Buffer], continues: [n], close: reason | undefined }
  const st = (id) => got.get(id) ?? (got.set(id, { data: [], bytes: 0, continues: [], close: undefined }), got.get(id));
  let closed = null;
  ws.onmessage = (e) => {
    const m = Buffer.from(e.data);
    const id = m.readUInt32LE(1), s = st(id);
    if (m[0] === 2) { s.data.push(m.subarray(5)); s.bytes += m.length - 5; }
    if (m[0] === 3) s.continues.push(m.readUInt32LE(5));
    if (m[0] === 4) s.close = m[5];
    ev.emit("packet", m[0], id);
  };
  opened.add(() => ws.close());
  ws.onclose = (e) => { closed = { code: e.code, reason: e.reason }; ev.emit("close"); };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("handshake failed")); });
  const until = async (test, ms = 5000) => {
    const t = Date.now();
    while (!test()) {
      if (Date.now() - t > ms) throw new Error(`timed out waiting for ${test}`);
      await sleep(5);
    }
  };
  let next = 1;
  return {
    ws, got, st, until,
    get closed() { return closed; },
    send: (type, id, payload) => ws.send(packet(type, id, payload)),
    open(host, port = 443, type = 1) { const id = next++; ws.send(packet(1, id, connectBody(type, port, host))); return id; },
    data: (id, payload) => ws.send(packet(2, id, payload)),
    closeStream: (id) => ws.send(packet(4, id, Buffer.from([2]))),
    reason: async (id, ms) => { await until(() => st(id).close !== undefined, ms); return st(id).close; },
    text: (id) => Buffer.concat(st(id).data).toString(),
    waitClosed: async (ms) => { await until(() => closed, ms); return closed; },
    end: () => ws.close(),
  };
}

// An upgrade request by hand: the response's status (101, or the refusal).
export async function upgrade(port, headers = {}, path = "/") {
  const sock = net.connect(port, "127.0.0.1");
  await once(sock, "connect");
  const h = { Host: "x", Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"), ...headers };
  sock.write(`GET ${path} HTTP/1.1\r\n${Object.entries(h).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
  let text = "";
  for await (const d of sock) { text += d; if (text.includes("\r\n\r\n")) break; }
  sock.destroy();
  return Number(text.split(" ")[1]);
}

// A raw WebSocket client: frames sent as given (masked unless told not),
// frames received parsed; its socket may be paused.
export async function raw(port, headers = { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.9" }) {
  const sock = net.connect(port, "127.0.0.1");
  opened.add(() => sock.destroy());
  await once(sock, "connect");
  const key = crypto.randomBytes(16).toString("base64");
  sock.write(`GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n`
    + `Sec-WebSocket-Key: ${key}\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
  const frames = [];
  let buf = Buffer.alloc(0), head = false, ended = false;
  const ev = new EventEmitter();
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    if (!head) {
      const i = buf.indexOf("\r\n\r\n");
      if (i < 0) return;
      if (!buf.subarray(0, i).toString().startsWith("HTTP/1.1 101")) throw new Error(buf.toString());
      head = true;
      buf = buf.subarray(i + 4);
    }
    for (;;) {
      if (buf.length < 2) break;
      let n = buf[1] & 127, off = 2;
      if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); off = 4; }
      else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + n) break;
      frames.push({ fin: !!(buf[0] & 0x80), op: buf[0] & 15, payload: buf.subarray(off, off + n) });
      buf = buf.subarray(off + n);
      ev.emit("frame");
    }
  });
  sock.on("end", () => { ended = true; });
  sock.on("close", () => { ended = true; ev.emit("frame"); });
  sock.on("error", () => {});
  const frame = (op, payload = Buffer.alloc(0), { fin = true, mask = true, rsv = 0, length } = {}) => {
    payload = Buffer.from(payload);
    const n = length ?? payload.length;
    const len = n < 126 ? Buffer.from([n]) : n < 65536 ? Buffer.from([126, n >> 8, n & 255])
      : (() => { const b = Buffer.alloc(9); b[0] = 127; b.writeBigUInt64BE(BigInt(n), 1); return b; })();
    if (mask) len[0] |= 0x80;
    const k = crypto.randomBytes(4);
    const body = Buffer.from(payload);
    if (mask) for (let i = 0; i < body.length; i++) body[i] ^= k[i & 3];
    return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | (rsv << 4) | op]), len, mask ? k : Buffer.alloc(0), body]);
  };
  return {
    sock, frames, frame,
    get ended() { return ended; },
    send: (op, payload, o) => sock.write(frame(op, payload, o)),
    wisp: (type, id, payload) => sock.write(frame(2, packet(type, id, payload))),
    // The close frame's code, once it comes.
    async closeCode(ms = 5000) {
      const t = Date.now();
      for (;;) {
        const c = frames.find((f) => f.op === 8);
        if (c) return c.payload.length >= 2 ? c.payload.readUInt16BE(0) : 1005;
        if (ended || Date.now() - t > ms) return null;
        await sleep(5);
      }
    },
    wispPackets: () => frames.filter((f) => f.op === 2).map((f) => ({ type: f.payload[0], id: f.payload.readUInt32LE(1), body: f.payload.subarray(5) })),
  };
}

// A host's socket for dial that connects at once (or never), and whose
// writes complete only when release(n) says.
export class HeldSocket extends EventEmitter {
  constructor({ connect = true } = {}) {
    super();
    this.writes = [];
    this.done = 0;
    this.readyState = "opening";
    if (connect) setImmediate(() => { this.readyState = "open"; this.emit("connect"); });
  }
  setNoDelay() {}
  setTimeout() {}
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  write(b, cb) { this.writes.push({ b, cb }); return false; }
  release(n) { for (let i = 0; i < n; i++) this.writes[this.done++].cb(); }
  destroy() { this.destroyed = true; }
}

// Hosts: an echo server; one that accepts and says nothing.
export async function host(onSocket) {
  const s = net.createServer(onSocket);
  opened.add(() => { s.close(); s.unref(); });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return { server: s, port: s.address().port, close: () => { s.close(); } };
}
export const echo = () => host((c) => { c.on("error", () => {}); c.pipe(c); });
export const silent = () => host((c) => { c.on("error", () => {}); });
