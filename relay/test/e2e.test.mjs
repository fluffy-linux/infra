// End to end: HTTPS through the relay to a local TLS server standing in
// for ghcr.io and its CDN (a certificate for both names, made by openssl
// for the run, trusted by the client alone): the registry's 401, its
// token, a blob's 307 to the CDN and the blob (32 MiB, checked), an
// upload (8 MiB to a host that reads slowly: the credits), a refused
// host.  Twice: with a Wisp client of the test's own that keeps to its
// credits, and with the SDK's own client, the Unkernel fork's
// js/core/net-wisp.ts, from the checkout UNKERNEL names (the fork's
// branch fluffy/v0.3.0-261211-8c60aa6; without UNKERNEL that half is
// skipped, saying so).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { Duplex } from "node:stream";
import { once } from "node:events";
import { relay, wisp, connectBody, GHCR, CDN, ORIGIN, cleanup } from "./helpers.mjs";

const registries = [];
after(() => { cleanup(); for (const s of registries) { s.closeAllConnections(); s.close(); } });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-e2e-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
  "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=ghcr.io",
  "-addext", "subjectAltName=DNS:ghcr.io,DNS:pkg-containers.githubusercontent.com"], { stdio: "ignore" });
const key = fs.readFileSync(path.join(dir, "key.pem")), cert = fs.readFileSync(path.join(dir, "cert.pem"));
fs.rmSync(dir, { recursive: true });

const BLOB = crypto.randomBytes(32 * 1024 * 1024);
const BLOB_SHA = crypto.createHash("sha256").update(BLOB).digest("hex");

// The registry and its CDN, as swctl upgrade saw them (2026-12-16): /v2/
// 401 with the token's realm; the token; the blob a 307 to the CDN.
async function registry() {
  const s = https.createServer({ key, cert }, (req, res) => {
    const name = req.headers.host;
    res.setHeader("X-Stand-In", "1");
    if (name === "ghcr.io" && req.url === "/v2/") {
      res.writeHead(401, { "WWW-Authenticate": 'Bearer realm="https://ghcr.io/token",service="ghcr.io"' });
      return res.end();
    }
    if (name === "ghcr.io" && req.url.startsWith("/token?")) return res.end(JSON.stringify({ token: "t0k" }));
    if (name === "ghcr.io" && req.url === `/v2/fluffy-linux/sw/blobs/sha256:${BLOB_SHA}`) {
      if (req.headers.authorization !== "Bearer t0k") { res.writeHead(401); return res.end(); }
      res.writeHead(307, { Location: `https://pkg-containers.githubusercontent.com/ghcr1/blobs/sha256:${BLOB_SHA}?sig=x` });
      return res.end();
    }
    if (name === "pkg-containers.githubusercontent.com" && req.url.startsWith(`/ghcr1/blobs/sha256:${BLOB_SHA}`)) {
      res.writeHead(200, { "Content-Length": BLOB.length });
      return res.end(BLOB);
    }
    if (name === "ghcr.io" && req.method === "POST" && req.url === "/upload") {
      // A host that reads slowly: 20 ms pauses, every 256 KiB.
      const h = crypto.createHash("sha256");
      let n = 0, since = 0;
      req.on("data", (d) => {
        h.update(d); n += d.length; since += d.length;
        if (since > 256 * 1024) { since = 0; req.pause(); setTimeout(() => req.resume(), 20); }
      });
      req.on("end", () => res.end(`${n} ${h.digest("hex")}`));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  registries.push(s);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return s;
}

// HTTPS over a stream the client opens (`open(host)`: a Duplex).  No
// agent: an agent, even agent: false's own, would make its own
// connection, past the relay, to the real host; and every answer must
// be the stand-in's.
function get(open, url, { method = "GET", headers = {}, body } = {}) {
  const u = new URL(url);
  return new Promise((ok, no) => {
    const req = https.request({
      method, host: u.hostname, defaultPort: 443, path: u.pathname + u.search, headers,
      createConnection: () => tls.connect({ socket: open(u.hostname), servername: u.hostname, ca: cert }),
    }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d));
      if (res.headers["x-stand-in"] !== "1") no(new Error(`${url}: not the stand-in`));
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on("error", no);
    });
    req.on("error", no);
    req.end(body);
  });
}

// What swctl upgrade does, and more.
async function scenario(open) {
  const v2 = await get(open, "https://ghcr.io/v2/");
  assert.equal(v2.status, 401);
  const tok = JSON.parse((await get(open, "https://ghcr.io/token?scope=repository:fluffy-linux/sw:pull&service=ghcr.io")).body).token;
  const blob = await get(open, `https://ghcr.io/v2/fluffy-linux/sw/blobs/sha256:${BLOB_SHA}`, { headers: { Authorization: `Bearer ${tok}` } });
  assert.equal(blob.status, 307);
  const cdn = await get(open, blob.headers.location);
  assert.equal(cdn.status, 200);
  assert.equal(crypto.createHash("sha256").update(cdn.body).digest("hex"), BLOB_SHA);
  const up = crypto.randomBytes(8 * 1024 * 1024);
  const sent = await get(open, "https://ghcr.io/upload", { method: "POST", body: up, headers: { "Content-Length": up.length } });
  assert.equal(sent.body.toString(), `${up.length} ${crypto.createHash("sha256").update(up).digest("hex")}`);
}

async function setup() {
  const reg = await registry();
  const port = reg.address().port;
  const r = await relay({ hosts: { [GHCR]: port, [CDN]: port }, names: { "ghcr.io": [GHCR], "pkg-containers.githubusercontent.com": [CDN], "example.com": ["93.184.215.14"] } });
  return { r, reg };
}

test("end to end, the test's own Wisp client (keeping to its credits)", async () => {
  const { r, reg } = await setup();
  const c = await wisp(r.url);
  await c.until(() => c.st(0).continues.length);
  const initial = c.st(0).continues[0];
  const streams = new Map();
  let next = 1000;
  c.ws.addEventListener("message", (e) => {
    const m = Buffer.from(e.data);
    const s = streams.get(m.readUInt32LE(1));
    if (!s) return;
    if (m[0] === 2) s.d.push(Buffer.from(m.subarray(5)));
    if (m[0] === 3) { s.credit = m.readUInt32LE(5); s.pump(); }
    if (m[0] === 4) { streams.delete(s.id); m[5] === 2 ? s.d.push(null) : s.d.destroy(new Error(`CLOSE 0x${m[5].toString(16)}`)); }
  });
  const open = (host) => {
    const id = next++;
    const s = { id, credit: initial, queue: [] };
    s.pump = () => {
      while (s.credit > 0 && s.queue.length) {
        const [chunk, cb] = s.queue.shift();
        for (let i = 0; i < chunk.length; i += 65536) {
          const b = Buffer.alloc(5 + Math.min(65536, chunk.length - i));
          b[0] = 2; b.writeUInt32LE(id, 1); chunk.copy(b, 5, i, i + 65536);
          c.ws.send(b);
          s.credit--;
        }
        cb();
      }
    };
    s.d = new Duplex({
      read() {},
      write(chunk, _, cb) { s.queue.push([chunk, cb]); s.pump(); },
      destroy(err, cb) { if (streams.has(id)) { streams.delete(id); c.closeStream(id); } cb(err); },
    });
    streams.set(id, s);
    c.send(1, id, connectBody(1, 443, host));
    return s.d;
  };
  await scenario(open);
  await assert.rejects(get(open, "https://example.com/"), /CLOSE 0x48/);
  c.end();
  await c.waitClosed();
  assert.match(r.logs.join("\n"), /refused tcp "example\.com":443: host not allowed/);
  assert.match(r.logs.at(-1), /closed: client closed \(1005\); \d+ streams, 1 refused, \d+ bytes/);
  reg.close();
  await r.close();
});

const SDK = process.env.UNKERNEL && path.join(process.env.UNKERNEL, "js/core/net-wisp.ts");
test("end to end, the SDK's own Wisp client (net-wisp.ts)", { skip: !SDK && "UNKERNEL unset: a checkout of the Unkernel fork's fluffy/v0.3.0-261211-8c60aa6" }, async () => {
  const { wispBackend } = await import(SDK);
  const { r, reg } = await setup();
  const logs = [];
  const backend = wispBackend(r.url, { headers: { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.77" }, log: (m) => logs.push(m) });
  // A NetConnection as a Duplex, driven as NetStack drives it: the
  // guest's TCP segments (at most its MSS, 1460 bytes) written one by
  // one, the SDK coalescing them into packets of at most 64 KiB.
  const open = (host) => {
    let conn, waiting = null;
    const d = new Duplex({
      read() {},
      write(chunk, _, cb) {
        for (let i = 0; i < chunk.length; i += 1460) conn.write(new Uint8Array(chunk.subarray(i, i + 1460)));
        if (conn.buffered > 1 << 20) waiting = cb; else cb();
      },
      destroy(err, cb) { conn.destroy(); cb(err); },
    });
    conn = backend.connect({ host, port: 443 }, {
      onConnect() {},
      onData: (u8) => d.push(Buffer.from(u8)),
      onEnd: () => d.push(null),
      onDrain: () => { if (waiting && conn.buffered <= 1 << 20) { const cb = waiting; waiting = null; cb(); } },
      onClose: (err) => (err ? d.destroy(err) : d.push(null)),
    });
    return d;
  };
  await scenario(open);
  await assert.rejects(get(open, "https://example.com/"), /blocked by the proxy/);
  // Names the SDK made up stand-in addresses for come back as names.
  const [fake] = await backend.lookup("ghcr.io");
  assert.match(fake, /^198\.1[89]\./);
  const v2 = await get((h) => open(h === "ghcr.io" ? fake : h), "https://ghcr.io/v2/");
  assert.equal(v2.status, 401);
  assert.match(logs.join("\n"), /wisp connected: .*buffer 64 packets/);
  backend.close();
  await new Promise((ok) => setTimeout(ok, 50));
  assert.match(r.logs.join("\n"), /closed: client closed \(1005\); \d+ streams, 1 refused/);
  assert.doesNotMatch(r.logs.join("\n"), /198\.51\.100\.77/);
  reg.close();
  await r.close();
});
