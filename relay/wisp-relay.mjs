// The relay (the user, 2026-12-16: "Fly.io it is then"): Fluffy's page at
// https://try.libfluffy.so (and the light lane's, https://light.libfluffy.so)
// runs a machine in the browser whose network is
// the Unkernel SDK's user-mode stack; a browser has no sockets, so the
// stack hands each of the guest's TCP connections to this server, over
// one WebSocket, in the Wisp v1 protocol (the SDK's js/core/net-wisp.ts
// is the client; https://github.com/MercuryWorkshop/wisp-protocol).  The
// relay opens the real connection, and decides whether it may: it, not
// the page, is the policy, since anyone can speak Wisp to it directly.
//
// The policy (the user's, 2026-12-16), each rule with its reason:
//   - The WebSocket's Origin is one of Fluffy's pages,
//     https://try.libfluffy.so or https://light.libfluffy.so (the light
//     lane's, 2026-12-21): a browser sets it and a page can't forge it,
//     so no other site's page can use the relay.  Both share the caps
//     below: one relay, one budget.  (A script outside a browser can send any Origin: the rules
//     below are what hold against it.)
//   - TCP only, to port 443 only, of the exact host names ghcr.io and
//     pkg-containers.githubusercontent.com: what `swctl upgrade` measured
//     to need (the registry's token, manifests and blobs, and the blob's
//     307 to its CDN).  The guest's TLS is end to end, so the relay sees
//     names and byte counts, never contents; and it is no open proxy.
//   - No address literals: a name is what the allowlist names (the SDK
//     sends names; its 198.18/15 stand-ins map back to them).
//   - The relay resolves each name itself and requires every address to
//     be public unicast (IPv4 and IPv6): an allowed name can't be pointed
//     at the relay's own network (Fly's private 6PN, the metadata
//     service, loopback) by whoever controls its DNS, or by a resolver
//     that lies.  It connects to the addresses it checked, never
//     resolving again.
//   - Per WebSocket at most 32 streams and 1 GiB; per client at most 4
//     WebSockets at once and 2 GiB a day: one page's fair share, enough
//     for upgrades, too little to be worth abusing.  The client is the
//     address in Fly-Client-IP, which Fly's proxy sets (the TCP peer is
//     the proxy); an IPv6 client is its /64, which one machine usually
//     has whole.  The day is UTC's.
//   - The whole relay at most RELAY_DAY a day (our addition, the hobby
//     budget: "no spend beyond Fly's free credit"): see the README's
//     costs.
// Refusals before the WebSocket are HTTP statuses (403 Origin, 429 a
// client's caps, 503 the relay's); after, Wisp CLOSEs with the reasons
// the protocol has (0x48 blocked, 0x49 throttled, 0x41 invalid, 0x42
// unreachable, 0x43 connect timed out, 0x44 refused, 0x47 idle).
//
// The log (stdout: Fly keeps it), one line per refusal and one per
// WebSocket as it closes, never a payload: the client as its network
// (IPv4 /24, IPv6 /48), the host and port asked for, the reason; and per
// WebSocket its streams, bytes and seconds.  The network is enough to see
// abuse coming from one place and to block it, without recording a
// person's address.  The full client address (an IPv6 one's /64) is
// kept only where the caps need it: in memory, and for the daily budget
// in the state file, today's counts alone (budget.json, below).
import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { accept, refuse } from "./websocket.mjs";

const KiB = 1024, MiB = 1024 * KiB, GiB = 1024 * MiB;

export const POLICY = {
  origins: ["https://try.libfluffy.so", "https://light.libfluffy.so"],
  hosts: ["ghcr.io", "pkg-containers.githubusercontent.com"],
  port: 443,
  streams: 32,                 // open streams per WebSocket
  socketBytes: 1 * GiB,        // bytes per WebSocket, both ways
  clientSockets: 4,            // WebSockets per client at once
  clientDay: 2 * GiB,          // bytes per client per UTC day, both ways
  // The relay's own day: 3 GiB, at most 100 GB in a 31-day month, $2.00
  // of egress at North America's and Europe's $0.02/GB, which with the
  // machine never stopped ($2.23 in such a month) and the volume stays
  // inside the Free plan's $5 a month (README, "Costs").
  relayDay: 3 * GiB,
};

// Wisp v1: [type u8][stream id u32 LE][payload].
const CONNECT = 1, DATA = 2, CONTINUE = 3, CLOSE = 4;
const TCP = 1, UDP = 2;
const R = { VOLUNTARY: 0x02, NETWORK: 0x03, INVALID: 0x41, UNREACHABLE: 0x42, CONNECT_TIMEOUT: 0x43,
  REFUSED: 0x44, IDLE: 0x47, BLOCKED: 0x48, THROTTLED: 0x49 };

// The timing and sizes, not policy (tests make them small).
export const LIMITS = {
  buffer: 64,                  // a stream's credit, in DATA packets (CONTINUE)
  maxMessage: 5 + 64 * KiB,    // a Wisp packet: the SDK sends at most 64 KiB of data in one
  upHigh: 1 * MiB,             // client data waiting for its hosts: past this, stop reading the WebSocket
  downHigh: 1 * MiB,           // data waiting for the client: past this, stop reading its hosts
  connectTimeout: 10_000,      // name lookup and TCP connect, all addresses
  idleTimeout: 120_000,        // a stream with nothing either way
  socketIdle: 300_000,         // a WebSocket with no streams (so that Fly can stop the machine)
  ping: 30_000,                // a WebSocket's ping; two unanswered and it is gone
  save: 30_000,                // the daily budget written to the state, when changed
};

// Public unicast: IPv4 but the special-purpose blocks (IANA's registry:
// this network, private, CGNAT, loopback, link-local, IETF, the
// documentation nets, the 6to4 relay, benchmarking, multicast, reserved
// and broadcast); IPv6 only in global unicast (2000::/3), but the
// IETF's (2001::/23: Teredo, ORCHID, ...), documentation (2001:db8::/32,
// 3fff::/20) and 6to4 (2002::/16, an IPv4 address inside).  So no
// loopback, unspecified, IPv4-mapped, NAT64, ULA (Fly's 6PN is fdaa::/16),
// link-local or multicast IPv6.
const denied4 = new net.BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]) {
  denied4.addSubnet(a, n, "ipv4");
}
const global6 = new net.BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const denied6 = new net.BlockList();
for (const [a, n] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) denied6.addSubnet(a, n, "ipv6");

export function isPublic(address) {
  const family = net.isIP(address);
  if (family === 4) return !denied4.check(address, "ipv4");
  if (family === 6) return global6.check(address, "ipv6") && !denied6.check(address, "ipv6");
  return false;
}

// A client: an IPv4 address whole, an IPv6 address's /64 (the caps'
// unit); its network, for the log: /24 or /48.
function expand6(a) {
  const [l, r = ""] = a.split("::");
  const left = l ? l.split(":") : [], right = r ? r.split(":") : [];
  const mid = a.includes("::") ? Array(8 - left.length - right.length).fill("0") : [];
  return [...left, ...mid, ...right].map((g) => g.padStart(4, "0"));
}
export function clientKey(ip) {
  return net.isIP(ip) === 6 ? `${expand6(ip).slice(0, 4).join(":")}::/64` : ip;
}
export function clientNet(ip) {
  return net.isIP(ip) === 6 ? `${expand6(ip).slice(0, 3).join(":")}::/48` : `${ip.split(".").slice(0, 3).join(".")}.0/24`;
}

// The day's byte counts, the relay's and each client's: in memory, and,
// with a state directory, in its budget.json too (written when changed,
// at most every LIMITS.save and when the relay stops; read back at
// start, if it is today's), so that a machine Fly stopped and started
// again keeps counting.  A new UTC day starts from nothing.
class Budget {
  constructor(dir, now) {
    this.file = dir && path.join(dir, "budget.json");
    this.now = now;
    this.day = this.today();
    this.relay = 0;
    this.clients = new Map();
    this.dirty = false;
    if (this.file && fs.existsSync(this.file)) {
      const s = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (s.day === this.day) {
        this.relay = s.relay;
        this.clients = new Map(Object.entries(s.clients));
      }
    }
  }
  today() { return new Date(this.now()).toISOString().slice(0, 10); }
  roll() {
    const d = this.today();
    if (d !== this.day) { this.day = d; this.relay = 0; this.clients.clear(); this.dirty = true; }
  }
  client(key) { this.roll(); return this.clients.get(key) ?? 0; }
  total() { this.roll(); return this.relay; }
  add(key, n) {
    this.roll();
    this.relay += n;
    this.clients.set(key, (this.clients.get(key) ?? 0) + n);
    this.dirty = true;
  }
  save() {
    if (!this.file || !this.dirty) return;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ day: this.day, relay: this.relay, clients: Object.fromEntries(this.clients) }));
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }
}

const packet = (type, id, payload) => {
  const b = Buffer.alloc(5 + (payload?.length ?? 0));
  b[0] = type;
  b.writeUInt32LE(id, 1);
  payload?.copy(b, 5);
  return b;
};
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const decoder = new TextDecoder("utf-8", { fatal: true });
const shown = (s) => JSON.stringify(String(s).slice(0, 80));

// The relay: an http.Server (GET /healthz answers "ok"; the WebSocket is
// at /), not yet listening; stop() closes every WebSocket and saves the
// budget.  Options, each the deployed relay's by default (main.mjs passes
// only the state directory):
//   policy     POLICY's fields
//   limits     LIMITS's fields
//   state      the budget's directory (none: memory only)
//   clientIp   (req) => the client's address (default: Fly-Client-IP)
//   resolve    (name) => its addresses (default: the system's resolver, all of them)
//   dial       (address, port) => a net.Socket connecting (default: net.connect)
//   now        () => milliseconds (the budget's day)
//   log        (line) => ...
export function createRelay(opts = {}) {
  const policy = { ...POLICY, ...opts.policy };
  const lim = { ...LIMITS, ...opts.limits };
  const hosts = new Set(policy.hosts);
  const log = opts.log ?? ((m) => console.log(m));
  const clientIp = opts.clientIp ?? ((req) => req.headers["fly-client-ip"]);
  const resolve = opts.resolve ?? (async (name) =>
    (await dns.lookup(name, { all: true, order: "ipv4first" })).map((a) => a.address));
  const dial = opts.dial ?? ((address, port) => net.connect({ host: address, port, noDelay: true }));
  const budget = new Budget(opts.state, opts.now ?? Date.now);
  const saver = setInterval(() => budget.save(), lim.save);
  saver.unref();
  const sockets = new Set();
  const perClient = new Map();

  // At most 60 refusal lines a minute, the rest counted (a client can ask
  // for refusals as fast as it likes; the log shouldn't grow with it).
  let lines = 0, dropped = 0, minute = 0;
  const refusal = (m) => {
    const t = Math.floor(Date.now() / 60_000);
    if (t !== minute) {
      if (dropped) log(`(${dropped} refusals not logged in the last minute)`);
      minute = t; lines = 0; dropped = 0;
    }
    if (++lines <= 60) log(m); else dropped++;
  };

  const server = http.createServer((req, res) => {
    const ok = req.method === "GET" && req.url === "/healthz";
    res.writeHead(ok ? 200 : 404, { "Content-Type": "text/plain" });
    res.end(ok ? "ok\n" : "");
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    const ip = clientIp(req);
    if (!net.isIP(ip ?? "")) {
      refusal(`refused: no client address (${shown(ip)})`);
      return refuse(socket, 400, "Bad Request");
    }
    const key = clientKey(ip), where = clientNet(ip);
    const origin = req.headers.origin ?? "";
    let why = null, status;
    if (req.url !== "/") [why, status] = [`path ${shown(req.url)}`, [404, "Not Found"]];
    else if (!policy.origins.includes(origin)) [why, status] = [`origin ${shown(origin)}`, [403, "Forbidden"]];
    else if (budget.total() >= policy.relayDay) [why, status] = ["the relay's day is spent", [503, "Service Unavailable"]];
    else if (budget.client(key) >= policy.clientDay) [why, status] = ["its day is spent", [429, "Too Many Requests"]];
    else if ((perClient.get(key) ?? 0) >= policy.clientSockets) [why, status] = [`${policy.clientSockets} WebSockets open`, [429, "Too Many Requests"]];
    if (why) {
      refusal(`${where} refused: ${why}`);
      return refuse(socket, ...status);
    }
    const ws = accept(req, socket, head, { maxMessage: lim.maxMessage });
    if (!ws) return refusal(`${where} refused: not a WebSocket handshake`);
    perClient.set(key, (perClient.get(key) ?? 0) + 1);
    wisp(ws, key, where);
  });

  // One WebSocket: its streams, its caps, its log line.
  function wisp(ws, key, where) {
    const t0 = Date.now();
    const streams = new Map();
    let bytes = 0, opened = 0, refused = 0, upQueued = 0, downPaused = false, alive = true, ending = null;
    const me = { stop };
    sockets.add(me);

    // Every relayed byte, both ways, counted against the caps; false (and
    // the WebSocket closing) once one is spent.
    function count(n) {
      bytes += n;
      budget.add(key, n);
      const spent = bytes > policy.socketBytes ? `${policy.socketBytes} bytes`
        : budget.client(key) > policy.clientDay ? "its day"
        : budget.total() > policy.relayDay ? "the relay's day" : null;
      if (spent) end(1008, `spent: ${spent}`, R.THROTTLED);
      return !spent;
    }

    // No streams for a while: closed, so that an open tab doesn't keep
    // the machine running; the SDK opens a new WebSocket when it next
    // needs one.
    let idle = null;
    const idleCheck = () => {
      clearTimeout(idle);
      if (streams.size === 0) idle = setTimeout(() => end(1000, "idle"), lim.socketIdle);
    };
    idleCheck();
    const pinger = setInterval(() => {
      if (!alive) return end(1001, "no answer to pings");
      alive = false;
      ws.ping();
    }, lim.ping);
    ws.on("frame", () => { alive = true; });

    function end(code, why, reason = 0x01) {
      if (ending) return;
      ending = why;
      for (const id of [...streams.keys()]) closeStream(id, reason);
      ws.close(code, why);
    }
    function stop() { end(1001, "relay stopping"); }

    ws.on("close", (code, why) => {
      ending ??= `${why} (${code})`;
      clearInterval(pinger);
      clearTimeout(idle);
      for (const st of streams.values()) st.sock?.destroy();
      streams.clear();
      sockets.delete(me);
      perClient.set(key, perClient.get(key) - 1);
      if (perClient.get(key) === 0) perClient.delete(key);
      log(`${where} closed: ${ending}; ${opened} streams, ${refused} refused, ${bytes} bytes, ${Math.round((Date.now() - t0) / 1000)} s`);
    });

    const send = (type, id, payload) => ws.send(packet(type, id, payload));

    // The client's data waiting for its hosts: past upHigh, the WebSocket
    // isn't read until it drains (TCP's backpressure on the client, all
    // streams at once; the credits below keep one stream from filling it).
    const upMore = (n) => { upQueued += n; if (upQueued > lim.upHigh) ws.pause(); };
    const upLess = (n) => { upQueued -= n; if (upQueued <= lim.upHigh / 2) ws.resume(); };
    // Data waiting for the client: past downHigh, no host is read until
    // the WebSocket drains.
    const downCheck = () => {
      if (!downPaused && ws.bufferedAmount > lim.downHigh) {
        downPaused = true;
        for (const st of streams.values()) st.sock?.pause();
      }
    };
    ws.on("drain", () => {
      if (!downPaused) return;
      downPaused = false;
      for (const st of streams.values()) st.sock?.resume();
    });

    function closeStream(id, reason) {
      const st = streams.get(id);
      if (!st) return;
      streams.delete(id);
      st.sock?.destroy();
      upLess(st.waiting);
      send(CLOSE, id, Buffer.from([reason]));
      idleCheck();
    }

    let quiet = false;
    function refuseStream(id, reason, what, why) {
      refused++;
      send(CLOSE, id, Buffer.from([reason]));
      if (refused <= 20) refusal(`${where} refused ${what}: ${why}`);
      else if (!quiet) { quiet = true; refusal(`${where} refused more; not logged`); }
    }

    // Flow control, client to host (Wisp's CONTINUE): a stream may send
    // `buffer` DATA packets beyond those the relay has written to its
    // host.  CONTINUE sets the client's credit (it doesn't add to it), and
    // packets already on their way when it arrives were sent on the old
    // credit, so the relay counts the most the client could ever send
    // (`allowed`: every credit given, in full) and gives only what keeps
    // that within `buffer` of what is written: credit = written + buffer
    // - allowed.  A client sending past `allowed` breaks the protocol:
    // its stream is closed (throttled).  Sent when the credit is half a
    // buffer or more: a smaller one would cut the client's credit short.
    // That never stalls: a credit is sent only once allowed - written is
    // at most half a buffer, so the client loses at most that much of its
    // old credit; once all it sent is written, the next is at least half.
    function credit(id, st) {
      const more = st.written + lim.buffer - st.allowed;
      if (more >= lim.buffer / 2 && streams.get(id) === st) {
        st.allowed += more;
        send(CONTINUE, id, u32(more));
      }
    }

    function toHost(id, st, body) {
      st.sock.write(body, () => {
        if (streams.get(id) !== st) return;
        st.written++;
        st.waiting -= body.length;
        upLess(body.length);
        credit(id, st);
      });
    }

    async function connect(id, st, name, port) {
      const deadline = Date.now() + lim.connectTimeout;
      // The lookup: its addresses, [] for none (or an error), null for
      // none in time.
      let timer;
      const addrs = await Promise.race([
        resolve(name).catch(() => []),
        new Promise((done) => { timer = setTimeout(() => done(null), lim.connectTimeout); }),
      ]);
      clearTimeout(timer);
      if (streams.get(id) !== st) return;
      const what = `${shown(name)}:${port}`;
      if (addrs === null) { streams.delete(id); idleCheck(); return refuseStream(id, R.CONNECT_TIMEOUT, what, "lookup timed out"); }
      if (!addrs.length) { streams.delete(id); idleCheck(); return refuseStream(id, R.UNREACHABLE, what, "no address"); }
      const inside = addrs.filter((a) => !isPublic(a));
      if (inside.length) {
        streams.delete(id);
        idleCheck();
        return refuseStream(id, R.BLOCKED, what, `resolves to ${inside.join(" ")}, not public`);
      }
      // Each address in turn, until one connects or the time is up.
      let reason = R.UNREACHABLE;
      for (const a of addrs) {
        const left = deadline - Date.now();
        if (left <= 0) { reason = R.CONNECT_TIMEOUT; break; }
        const sock = dial(a, port);
        st.sock = sock;
        const err = await new Promise((done) => {
          const t = setTimeout(() => done({ code: "ETIMEDOUT" }), left);
          sock.once("connect", () => { clearTimeout(t); done(null); });
          sock.once("error", (e) => { clearTimeout(t); done(e); });
        });
        if (streams.get(id) !== st) return sock.destroy();
        if (!err) return wire(id, st, sock);
        sock.destroy();
        st.sock = null;
        reason = err.code === "ETIMEDOUT" ? R.CONNECT_TIMEOUT : err.code === "ECONNREFUSED" ? R.REFUSED
          : ["EHOSTUNREACH", "ENETUNREACH"].includes(err.code) ? R.UNREACHABLE : R.NETWORK;
      }
      closeStream(id, reason);
    }

    // A connected stream: what waited is written; the host's data goes to
    // the client; nothing either way for idleTimeout closes it.
    function wire(id, st, sock) {
      sock.setNoDelay(true);
      sock.setTimeout(lim.idleTimeout);
      sock.on("timeout", () => closeStream(id, R.IDLE));
      sock.on("error", () => {});
      sock.on("data", (b) => {
        if (!count(b.length)) return;
        send(DATA, id, b);
        downCheck();
      });
      sock.on("close", (hadError) => { if (streams.get(id) === st) closeStream(id, hadError ? R.NETWORK : R.VOLUNTARY); });
      if (downPaused) sock.pause();
      st.wired = true;
      for (const b of st.pending.splice(0)) toHost(id, st, b);
    }

    ws.on("message", (m) => {
      if (ending) return;
      if (m.length < 5) return end(1002, "short Wisp packet");
      const type = m[0], id = m.readUInt32LE(1), body = m.subarray(5);
      if (type === CONNECT) {
        if (id === 0 || streams.has(id)) return end(1002, `CONNECT on stream ${id}`);
        let name = "";
        try { name = decoder.decode(body.subarray(3)); } catch { name = ""; }
        const kind = body[0], port = body.length >= 3 ? body.readUInt16LE(1) : 0;
        const what = `${kind === UDP ? "udp" : "tcp"} ${shown(name)}:${port}`;
        if (body.length < 4 || !name || name.length > 253 || (kind !== TCP && kind !== UDP)) return refuseStream(id, R.INVALID, what, "invalid CONNECT");
        if (kind !== TCP) return refuseStream(id, R.BLOCKED, what, "TCP only");
        if (net.isIP(name) || name.startsWith("[")) return refuseStream(id, R.BLOCKED, what, "an address, not a name");
        const host = name.toLowerCase();
        if (!hosts.has(host)) return refuseStream(id, R.BLOCKED, what, "host not allowed");
        if (port !== policy.port) return refuseStream(id, R.BLOCKED, what, "port not allowed");
        if (streams.size >= policy.streams) return refuseStream(id, R.THROTTLED, what, `${policy.streams} streams open`);
        // pending: the client's data before the host's connection (Wisp
        // has no connect acknowledgement: the guest's TLS hello follows the
        // CONNECT at once); waiting: its bytes not yet written to the host.
        const st = { sock: null, wired: false, pending: [], waiting: 0, received: 0, written: 0, allowed: lim.buffer };
        streams.set(id, st);
        opened++;
        clearTimeout(idle);
        connect(id, st, host, port);
      } else if (type === DATA) {
        const st = streams.get(id);
        if (!st || !body.length) return;
        if (++st.received > st.allowed) return closeStream(id, R.THROTTLED);
        if (!count(body.length)) return;
        upMore(body.length);
        st.waiting += body.length;
        if (st.wired) toHost(id, st, body);
        else st.pending.push(body);
      } else if (type === CLOSE) {
        const st = streams.get(id);
        if (!st) return;
        streams.delete(id);
        st.sock?.destroy();
        upLess(st.waiting);
        idleCheck();
      }
      // A CONTINUE from the client means nothing (Wisp v1's flow control
      // is the client's alone); any other type is ignored, as the
      // protocol's extensions would be.
    });

    // Wisp's opening: CONTINUE on stream 0, every new stream's credit.
    send(CONTINUE, 0, u32(lim.buffer));
  }

  // Stopping (Fly stops an idle machine with SIGTERM, main.mjs): no new
  // WebSockets, the open ones closed (1001), the budget saved.
  server.stop = () => {
    clearInterval(saver);
    server.close();
    for (const s of [...sockets]) s.stop();
    budget.save();
  };
  server.budget = budget;
  return server;
}
