// The relay's policy, each rule both ways; its caps; its flow control and
// backpressure; its timeouts; its stopping.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { isPublic, clientKey, clientNet } from "../wisp-relay.mjs";
import { relay, wisp, upgrade, raw, echo, silent, host, HeldSocket, sleep, GHCR, CDN, ORIGIN, cleanup } from "./helpers.mjs";

after(cleanup);

const BLOCKED = 0x48, THROTTLED = 0x49, INVALID = 0x41, UNREACHABLE = 0x42, CONNECT_TIMEOUT = 0x43, REFUSED = 0x44, IDLE = 0x47, VOLUNTARY = 0x02;

test("public unicast: IANA's special blocks out, IPv4 and IPv6", () => {
  for (const a of [GHCR, CDN, "8.8.8.8", "1.1.1.1", "2606:50c0:8000::154", "2a04:4e42::644"]) assert.equal(isPublic(a), true, a);
  for (const a of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.255", "127.0.0.1", "169.254.169.254", "172.16.0.1",
    "172.31.255.255", "192.0.0.8", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255",
    "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::808:808", "fe80::1", "fc00::1", "fdaa::3", "ff02::1",
    "2001::1", "2001:db8::1", "2002:a00:1::1", "3fff::1", "not an address", ""]) assert.equal(isPublic(a), false, a);
  for (const a of ["100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255"]) {
    assert.equal(isPublic(a), true, a);
  }
});

test("clients: IPv4 whole, IPv6 by /64; logged by /24 and /48", () => {
  assert.equal(clientKey("198.51.100.7"), "198.51.100.7");
  assert.equal(clientKey("2001:db8:1:2:3:4:5:6"), "2001:0db8:0001:0002::/64");
  assert.equal(clientKey("2001:db8:1:2::9"), clientKey("2001:db8:1:2:ffff::1"));
  assert.notEqual(clientKey("2001:db8:1:2::9"), clientKey("2001:db8:1:3::9"));
  assert.equal(clientNet("198.51.100.7"), "198.51.100.0/24");
  assert.equal(clientNet("2001:db8:1:2::9"), "2001:0db8:0001::/48");
});

test("health: GET /healthz is ok, anything else not found", async () => {
  const r = await relay();
  const h = await fetch(`http://127.0.0.1:${r.port}/healthz`);
  assert.equal(h.status, 200);
  assert.equal(await h.text(), "ok\n");
  assert.equal((await fetch(`http://127.0.0.1:${r.port}/`)).status, 404);
  await r.close();
});

test("Origin: only https://try.libfluffy.so and https://light.libfluffy.so", async () => {
  const r = await relay();
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.1" }), 101);
  assert.equal(await upgrade(r.port, { Origin: "https://light.libfluffy.so", "Fly-Client-IP": "198.51.100.1" }), 101);
  assert.equal(await upgrade(r.port, { Origin: "https://light.libfluffy.so.evil.example", "Fly-Client-IP": "198.51.100.1" }), 403);
  assert.equal(await upgrade(r.port, { Origin: "https://evil.example", "Fly-Client-IP": "198.51.100.1" }), 403);
  assert.equal(await upgrade(r.port, { Origin: "http://try.libfluffy.so", "Fly-Client-IP": "198.51.100.1" }), 403);
  assert.equal(await upgrade(r.port, { Origin: "https://try.libfluffy.so.evil.example", "Fly-Client-IP": "198.51.100.1" }), 403);
  assert.equal(await upgrade(r.port, { "Fly-Client-IP": "198.51.100.1" }), 403);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.1" }, "/other"), 404);
  await assert.rejects(wisp(r.url, { origin: "https://evil.example" }));
  assert.match(r.logs.join("\n"), /198\.51\.100\.0\/24 refused: origin "https:\/\/evil\.example"/);
  await r.close();
});

test("the client's address: Fly-Client-IP, required", async () => {
  const r = await relay();
  assert.equal(await upgrade(r.port, { Origin: ORIGIN }), 400);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "nonsense" }), 400);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "2001:db8::1" }), 101);
  await r.close();
});

test("Wisp opens with CONTINUE on stream 0: each stream's credit", async () => {
  const r = await relay();
  const c = await wisp(r.url);
  await c.until(() => c.st(0).continues.length);
  assert.deepEqual(c.st(0).continues, [64]);
  c.end();
  await r.close();
});

test("allowed: TCP to ghcr.io and pkg-containers.githubusercontent.com, port 443", async () => {
  const e = await echo();
  const r = await relay({ hosts: { [GHCR]: e.port, [CDN]: e.port } });
  const c = await wisp(r.url);
  for (const name of ["ghcr.io", "pkg-containers.githubusercontent.com", "GHCR.io"]) {
    const id = c.open(name);
    c.data(id, Buffer.from(`hello ${name}`));     // before any answer: Wisp has no connect acknowledgement
    await c.until(() => c.text(id) === `hello ${name}`);
    c.closeStream(id);
  }
  assert.deepEqual(r.dialed, [`${GHCR}:443`, `${CDN}:443`, `${GHCR}:443`]);
  c.end();
  await c.waitClosed();
  assert.match(r.logs.at(-1), /198\.51\.100\.0\/24 closed: client closed \(1005\); 3 streams, 0 refused, \d+ bytes/);
  e.close();
  await r.close();
});

test("refused: other hosts, ports, address literals, UDP, nonsense (0x48, 0x41)", async () => {
  const e = await echo();
  const r = await relay({ hosts: { [GHCR]: e.port }, names: { "ghcr.io": [GHCR], "example.com": ["93.184.215.14"] } });
  const c = await wisp(r.url);
  const cases = [
    ["example.com", 443, 1, BLOCKED], ["ghcr.io.", 443, 1, BLOCKED], ["evil.ghcr.io", 443, 1, BLOCKED],
    ["ghcr.io", 80, 1, BLOCKED], ["ghcr.io", 22, 1, BLOCKED], ["ghcr.io", 8443, 1, BLOCKED],
    [GHCR, 443, 1, BLOCKED], ["::1", 443, 1, BLOCKED], ["[::1]", 443, 1, BLOCKED], ["2606:50c0:8000::154", 443, 1, BLOCKED],
    ["ghcr.io", 443, 2, BLOCKED], ["ghcr.io", 443, 7, INVALID], ["", 443, 1, INVALID], ["x".repeat(254), 443, 1, INVALID],
  ];
  for (const [name, port, type, want] of cases) {
    const id = c.open(name, port, type);
    c.data(id, Buffer.from("GET / HTTP/1.1\r\n\r\n"));
    assert.equal(await c.reason(id), want, `${name}:${port} type ${type}`);
  }
  assert.deepEqual(r.dialed, []);
  // Invalid UTF-8 in the name.
  c.send(1, 99, Buffer.concat([Buffer.from([1, 0xbb, 1]), Buffer.from([0xff, 0xfe])]));
  assert.equal(await c.reason(99), INVALID);
  const log = r.logs.join("\n");
  assert.match(log, /refused tcp "example\.com":443: host not allowed/);
  assert.match(log, /refused tcp "ghcr\.io":80: port not allowed/);
  assert.match(log, /refused tcp "140\.82\.112\.33":443: an address, not a name/);
  assert.match(log, /refused udp "ghcr\.io":443: TCP only/);
  assert.doesNotMatch(log, /198\.51\.100\.7/);    // the network, never the address
  // Still good for an allowed stream after all that.
  const ok = c.open("ghcr.io");
  c.data(ok, Buffer.from("still"));
  await c.until(() => c.text(ok) === "still");
  c.end();
  e.close();
  await r.close();
});

test("refused after resolution: any address not public unicast (0x48); none at all (0x42)", async () => {
  let answer;
  const r = await relay({ names: { "ghcr.io": () => answer, "pkg-containers.githubusercontent.com": () => { throw new Error("SERVFAIL"); } } });
  const c = await wisp(r.url);
  for (const a of [["10.0.0.1"], ["127.0.0.1"], ["169.254.169.254"], ["100.64.0.1"], ["224.0.0.1"], ["0.0.0.0"],
    ["fdaa::3"], ["::1"], ["::ffff:127.0.0.1"], ["fe80::1"], ["2002:a00:1::1"], [GHCR, "10.0.0.1"], ["2606:50c0:8000::154", "fd00::1"]]) {
    answer = a;
    const id = c.open("ghcr.io");
    assert.equal(await c.reason(id), BLOCKED, a.join(" "));
  }
  answer = [];
  assert.equal(await c.reason(c.open("ghcr.io")), UNREACHABLE);
  assert.equal(await c.reason(c.open("pkg-containers.githubusercontent.com")), UNREACHABLE);
  assert.deepEqual(r.dialed, []);
  assert.match(r.logs.join("\n"), /refused "ghcr\.io":443: resolves to 10\.0\.0\.1, not public/);
  c.end();
  await r.close();
});

test("each checked address in turn, never resolved again", async () => {
  const e = await echo();
  const closed = await host((s) => s.destroy());
  // The first address refuses (a closed port), the second answers.
  const shut = await host(() => {});
  const shutPort = shut.port;
  shut.server.close();
  const r = await relay({ names: { "ghcr.io": ["1.1.1.1", "8.8.8.8"] }, hosts: { "1.1.1.1": shutPort, "8.8.8.8": e.port } });
  const c = await wisp(r.url);
  const id = c.open("ghcr.io");
  c.data(id, Buffer.from("second"));
  await c.until(() => c.text(id) === "second");
  assert.deepEqual(r.dialed, ["1.1.1.1:443", "8.8.8.8:443"]);
  c.end();
  e.close(); closed.close();
  await r.close();
});

test("a host that refuses: 0x44; one that closes: 0x02", async () => {
  const shut = await host(() => {});
  const shutPort = shut.port;
  shut.server.close();
  const bye = await host((s) => s.end("bye"));
  const r = await relay({ names: { "ghcr.io": [GHCR], "pkg-containers.githubusercontent.com": [CDN] }, hosts: { [GHCR]: shutPort, [CDN]: bye.port } });
  const c = await wisp(r.url);
  assert.equal(await c.reason(c.open("ghcr.io")), REFUSED);
  const id = c.open("pkg-containers.githubusercontent.com");
  assert.equal(await c.reason(id), VOLUNTARY);
  assert.equal(c.text(id), "bye");
  c.end();
  bye.close();
  await r.close();
});

test("caps: 32 streams per WebSocket (0x49)", async () => {
  const s = await silent();
  const r = await relay({ hosts: { [GHCR]: s.port } });
  const c = await wisp(r.url);
  const ids = Array.from({ length: 32 }, () => c.open("ghcr.io"));
  await c.until(() => r.dialed.length === 32);
  const over = c.open("ghcr.io");
  assert.equal(await c.reason(over), THROTTLED);
  assert.ok(ids.every((id) => c.st(id).close === undefined));
  c.closeStream(ids[0]);
  await sleep(50);
  const again = c.open("ghcr.io");
  await c.until(() => r.dialed.length === 33);
  assert.equal(c.st(again).close, undefined);
  assert.match(r.logs.join("\n"), /32 streams open/);
  c.end();
  s.close();
  await r.close();
});

test("caps: bytes per WebSocket, both ways (its streams 0x49, the WebSocket 1008)", async () => {
  const big = await host((s) => { s.on("error", () => {}); s.write(Buffer.alloc(3000)); });
  const r = await relay({ hosts: { [GHCR]: big.port }, policy: { socketBytes: 2000 } });
  const c = await wisp(r.url);
  const id = c.open("ghcr.io");
  assert.equal(await c.reason(id), THROTTLED);
  const closed = await c.waitClosed();
  assert.equal(closed.code, 1008);
  assert.ok(c.st(id).bytes <= 2000);
  assert.match(r.logs.at(-1), /closed: spent: 2000 bytes/);
  // Client to host counts too.
  const e = await echo();
  const r2 = await relay({ hosts: { [GHCR]: e.port }, policy: { socketBytes: 2000 } });
  const c2 = await wisp(r2.url);
  const id2 = c2.open("ghcr.io");
  c2.data(id2, Buffer.alloc(900));      // 900 up, 900 back
  await c2.until(() => c2.st(id2).bytes === 900);
  c2.data(id2, Buffer.alloc(900));
  assert.equal(await c2.reason(id2), THROTTLED);
  assert.equal((await c2.waitClosed()).code, 1008);
  big.close(); e.close();
  await r.close(); await r2.close();
});

test("caps: 4 WebSockets per client at once; an IPv6 client is its /64", async () => {
  const r = await relay();
  const open = [];
  for (let i = 0; i < 4; i++) open.push(await wisp(r.url, { ip: "198.51.100.20" }));
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.20" }), 429);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.21" }), 101);
  open[0].end();
  await open[0].waitClosed();
  await sleep(20);
  open.push(await wisp(r.url, { ip: "198.51.100.20" }));
  for (let i = 0; i < 4; i++) open.push(await wisp(r.url, { ip: `2001:db8:5:6::${i + 1}` }));
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "2001:db8:5:6:abcd::99" }), 429);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "2001:db8:5:7::1" }), 101);
  assert.match(r.logs.join("\n"), /198\.51\.100\.0\/24 refused: 4 WebSockets open/);
  for (const c of open) c.end();
  await r.close();
});

test("caps: a client's day, kept across a restart, new the next UTC day; the relay's day", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-budget-"));
  let now = Date.parse("2026-12-16T12:00:00Z");
  const big = await host((s) => { s.on("error", () => {}); s.end(Buffer.alloc(1500)); });
  const opts = { hosts: { [GHCR]: big.port }, policy: { clientDay: 1000, relayDay: 2500 }, state: dir, now: () => now };
  let r = await relay(opts);
  let c = await wisp(r.url, { ip: "198.51.100.30" });
  assert.equal(await c.reason(c.open("ghcr.io")), THROTTLED);
  assert.equal((await c.waitClosed()).code, 1008);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.30" }), 429);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.31" }), 101);
  await r.close();      // saves
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "budget.json"), "utf8"));
  assert.equal(saved.day, "2026-12-16");
  assert.ok(saved.clients["198.51.100.30"] >= 1000);
  // Fly stopped the machine and started it again: still spent.
  r = await relay(opts);
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.30" }), 429);
  // Another client spends the relay's day: everyone refused (503).
  c = await wisp(r.url, { ip: "198.51.100.32" });
  assert.equal(await c.reason(c.open("ghcr.io")), THROTTLED);
  await c.waitClosed();
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.33" }), 503);
  // The next UTC day: all new.
  now = Date.parse("2026-12-17T00:00:01Z");
  assert.equal(await upgrade(r.port, { Origin: ORIGIN, "Fly-Client-IP": "198.51.100.30" }), 101);
  await r.close();
  big.close();
  fs.rmSync(dir, { recursive: true });
});

test("flow control: credit = written + buffer - all ever given; past it, 0x49", async () => {
  const held = [];
  const r = await relay({ dial: () => { const s = new HeldSocket(); held.push(s); return s; }, limits: { buffer: 8 } });
  const c = await wisp(r.url);
  await c.until(() => c.st(0).continues.length);
  assert.equal(c.st(0).continues[0], 8);
  const id = c.open("ghcr.io");
  for (let i = 0; i < 8; i++) c.data(id, Buffer.from([i]));    // the whole credit
  await c.until(() => held[0]?.writes.length === 8);
  await sleep(20);
  assert.deepEqual(c.st(id).continues, []);           // nothing written: no credit
  held[0].release(3);
  await sleep(20);
  assert.deepEqual(c.st(id).continues, []);           // 3 < half a buffer
  held[0].release(1);
  await c.until(() => c.st(id).continues.length === 1);
  assert.deepEqual(c.st(id).continues, [4]);          // 4 written: 4 + 8 - 8
  for (let i = 0; i < 4; i++) c.data(id, Buffer.from([i]));
  await c.until(() => held[0].writes.length === 12);
  held[0].release(8);                                 // one by one: at 8 written 8 + 8 - 12, at 12 12 + 8 - 16
  await c.until(() => c.st(id).continues.length === 3);
  assert.deepEqual(c.st(id).continues, [4, 4, 4]);
  // A client past what it could ever have had (every credit in full: 20,
  // 12 sent): 8 more allowed, a ninth too many.
  for (let i = 0; i < 9; i++) c.data(id, Buffer.from([i]));
  assert.equal(await c.reason(id), THROTTLED);
  c.end();
  await r.close();
});

test("backpressure, client to host: past upHigh the WebSocket isn't read", async () => {
  const held = [];
  const r = await relay({ dial: () => { const s = new HeldSocket(); held.push(s); return s; },
    limits: { buffer: 64, upHigh: 256 * 1024 } });
  const w = await raw(r.port);
  const id = 1;
  w.wisp(1, id, Buffer.from([1, 0xbb, 1, ...Buffer.from("ghcr.io")]));
  const chunk = crypto.randomBytes(64 * 1024);
  for (let i = 0; i < 64; i++) w.wisp(2, id, chunk);              // 4 MiB, within the credit
  await sleep(300);
  const before = held[0].writes.length;
  assert.ok(before >= 4 && before < 16, `${before} packets read with 256 KiB the most waiting`);
  held[0].release(before);
  await sleep(300);
  assert.ok(held[0].writes.length > before);                    // reading again
  for (let k = 0; k < 20 && held[0].writes.length < 64; k++) { held[0].release(held[0].writes.length - held[0].done); await sleep(50); }
  assert.equal(held[0].writes.length, 64);
  w.sock.destroy();
  await r.close();
});

test("backpressure, host to client: past downHigh the hosts aren't read", async (t) => {
  let pushed = 0, blocked = false;
  const total = 256 * 1024 * 1024;
  const data = crypto.randomBytes(1024 * 1024);
  const want = crypto.createHash("sha256");
  for (let i = 0; i < 256; i++) want.update(data);
  const fire = await host((s) => {
    s.on("error", () => {});
    const more = () => {
      while (pushed < total) {
        pushed += data.length;
        if (!s.write(data)) { blocked = true; return s.once("drain", () => { blocked = false; more(); }); }
      }
      s.end();
    };
    more();
  });
  const r = await relay({ hosts: { [GHCR]: fire.port } });
  const w = await raw(r.port);
  w.sock.pause();                                                // the client reads nothing
  w.wisp(1, 1, Buffer.from([1, 0xbb, 1, ...Buffer.from("ghcr.io")]));
  await sleep(1000);
  const stalled = pushed;
  await sleep(500);
  assert.equal(pushed, stalled, "the host is held");
  assert.ok(blocked && stalled < 48 * 1024 * 1024, `the host pushed ${stalled} bytes`);
  t.diagnostic(`the host held after ${stalled} of ${total} bytes (kernel buffers both sides, and downHigh)`);
  w.sock.resume();
  const got = crypto.createHash("sha256");
  let n = 0;
  for (let k = 0; k < 600; k++) {
    const ps = w.frames.splice(0).filter((f) => f.op === 2).map((f) => f.payload);
    for (const p of ps) if (p[0] === 2) { got.update(p.subarray(5)); n += p.length - 5; }
    if (n === total) break;
    await sleep(20);
  }
  assert.equal(n, total);
  assert.equal(got.digest("hex"), want.digest("hex"));
  w.sock.destroy();
  fire.close();
  await r.close();
});

test("timeouts: lookup and connect (0x43), idle stream (0x47), idle WebSocket (1000), unanswered pings (1001)", async () => {
  const s = await silent();
  const r = await relay({
    names: { "ghcr.io": () => new Promise(() => {}), "pkg-containers.githubusercontent.com": [CDN] },
    dial: (a) => a === CDN ? new HeldSocket({ connect: false }) : null,
    limits: { connectTimeout: 100 },
  });
  const c = await wisp(r.url);
  assert.equal(await c.reason(c.open("ghcr.io")), CONNECT_TIMEOUT);
  assert.equal(await c.reason(c.open("pkg-containers.githubusercontent.com")), CONNECT_TIMEOUT);
  c.end();
  await r.close();

  const r2 = await relay({ hosts: { [GHCR]: s.port }, limits: { idleTimeout: 150, socketIdle: 300 } });
  const c2 = await wisp(r2.url);
  const t0 = Date.now();
  assert.equal(await c2.reason(c2.open("ghcr.io")), IDLE);
  assert.ok(Date.now() - t0 >= 140);
  assert.equal((await c2.waitClosed()).code, 1000);           // no streams left, then idle
  assert.match(r2.logs.at(-1), /closed: idle/);
  await r2.close();

  const r3 = await relay({ limits: { ping: 100 } });
  const w = await raw(r3.port);                                // answers no pings
  assert.equal(await w.closeCode(2000), 1001);
  assert.ok(w.frames.some((f) => f.op === 9));
  const c3 = await wisp(r3.url);                               // Node's WebSocket answers them
  await sleep(450);
  assert.equal(c3.closed, null);
  c3.end();
  await r3.close();
  s.close();
});

test("protocol errors close the WebSocket (1002)", async () => {
  const r = await relay();
  for (const bad of [[1, 0, [1, 0xbb, 1, ...Buffer.from("ghcr.io")]], [9, 1, []]]) {
    const w = await raw(r.port);
    if (bad[0] === 9) w.send(2, Buffer.from([1, 2, 3]));       // shorter than a packet
    else w.wisp(...bad);
    assert.equal(await w.closeCode(), 1002);
  }
  const w = await raw(r.port);
  w.wisp(1, 5, Buffer.from([1, 0xbb, 1, ...Buffer.from("ghcr.io")]));
  w.wisp(1, 5, Buffer.from([1, 0xbb, 1, ...Buffer.from("ghcr.io")]));
  assert.equal(await w.closeCode(), 1002);
  await r.close();
});

test("stopping: streams closed, WebSockets closed (1001), the budget saved", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-stop-"));
  const e = await echo();
  const r = await relay({ hosts: { [GHCR]: e.port }, state: dir });
  const c = await wisp(r.url);
  const id = c.open("ghcr.io");
  c.data(id, Buffer.from("x"));
  await c.until(() => c.text(id) === "x");
  r.server.stop();
  assert.equal(await c.reason(id), 0x01);
  assert.equal((await c.waitClosed()).code, 1001);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "budget.json"), "utf8")).relay, 2);
  assert.equal(await fetch(`http://127.0.0.1:${r.port}/healthz`).then(() => "up", () => "down"), "down");
  e.close();
  fs.rmSync(dir, { recursive: true });
});
