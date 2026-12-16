// The relay's own WebSocket (RFC 6455, server side): the handshake, frames
// whole and in fragments, control frames, and every malformed frame
// closing with its code.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { accept } from "../websocket.mjs";
import { raw, upgrade, sleep, cleanup } from "./helpers.mjs";

after(cleanup);

// A server echoing each message back; its sockets' close codes recorded.
async function server(maxMessage = 1000) {
  const s = http.createServer();
  const got = [], closes = [];
  s.on("upgrade", (req, sock, head) => {
    const ws = accept(req, sock, head, { maxMessage });
    if (!ws) return;
    ws.on("message", (m) => { got.push(m); ws.send(m); });
    ws.on("close", (code, why) => closes.push([code, why]));
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return { s, port: s.address().port, got, closes, close: () => { s.closeAllConnections(); s.close(); } };
}

test("handshake: a GET upgrade, a 16-byte key, version 13", async () => {
  const srv = await server();
  assert.equal(await upgrade(srv.port), 101);
  assert.equal(await upgrade(srv.port, { "Sec-WebSocket-Version": "8" }), 426);
  assert.equal(await upgrade(srv.port, { "Sec-WebSocket-Key": "c2hvcnQ=" }), 400);
  assert.equal(await upgrade(srv.port, { "Sec-WebSocket-Key": null }), 400);
  assert.equal(await upgrade(srv.port, { Upgrade: "h2c" }), 400);
  // Node's own WebSocket client checks the answer (Sec-WebSocket-Accept).
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/`);
  ws.binaryType = "arraybuffer";
  await once(ws, "open");
  ws.send(new Uint8Array([1, 2, 3]));
  const [m] = await once(ws, "message");
  assert.deepEqual([...new Uint8Array(m.data)], [1, 2, 3]);
  ws.close(1000);
  await once(ws, "close");
  srv.close();
});

test("messages: whole, in fragments (with a ping between), up to maxMessage, all lengths' encodings", async () => {
  const srv = await server(70000);
  const w = await raw(srv.port, {});
  w.send(2, Buffer.from("whole"));
  w.send(2, Buffer.from("fr"), { fin: false });
  w.send(9, Buffer.from("between"));
  w.send(0, Buffer.from("ag"), { fin: false });
  w.send(0, Buffer.from("ments"));
  const big = Buffer.alloc(70000, 7), mid = Buffer.alloc(300, 3);
  w.send(2, mid);
  w.send(2, big);
  // One frame in single bytes: the parser waits for each part.
  const f = w.frame(2, Buffer.from("trickle"));
  for (const b of f) { w.sock.write(Buffer.from([b])); await sleep(1); }
  const t = Date.now();
  while (srv.got.length < 5 && Date.now() - t < 3000) await sleep(5);
  assert.deepEqual(srv.got.map((m) => m.length > 100 ? m.length : m.toString()), ["whole", "fragments", 300, 70000, "trickle"]);
  assert.ok(srv.got[3].equals(big));
  const pong = w.frames.find((x) => x.op === 10);
  assert.equal(pong.payload.toString(), "between");
  // Echoed back unmasked, each length encoded its own way (7, 16, 64 bits).
  const echoed = w.frames.filter((x) => x.op === 2).map((x) => x.payload.length);
  assert.deepEqual(echoed.slice(0, 4), [5, 9, 300, 70000]);
  w.send(8, Buffer.from([0x03, 0xe8]));
  assert.equal(await w.closeCode(), 1000);
  srv.close();
});

test("malformed: each closes with its code", async () => {
  const srv = await server(1000);
  const cases = [
    ["unmasked", (w) => w.send(2, Buffer.from("x"), { mask: false }), 1002],
    ["reserved bit", (w) => w.send(2, Buffer.from("x"), { rsv: 4 }), 1002],
    ["opcode 3", (w) => w.send(3, Buffer.from("x")), 1002],
    ["text", (w) => w.send(1, Buffer.from("x")), 1003],
    ["control over 125", (w) => w.send(9, Buffer.alloc(126)), 1002],
    ["fragmented control", (w) => w.send(9, Buffer.from("x"), { fin: false }), 1002],
    ["continuation first", (w) => w.send(0, Buffer.from("x")), 1002],
    ["new message inside one", (w) => { w.send(2, Buffer.from("a"), { fin: false }); w.send(2, Buffer.from("b")); }, 1002],
    ["too big, by its header", (w) => w.sock.write(w.frame(2, Buffer.alloc(0), { length: 1 << 30 })), 1009],
    ["too big, by 64 bits", (w) => w.sock.write(w.frame(2, Buffer.alloc(0), { length: 2 ** 40 })), 1009],
    ["too big, in fragments", (w) => { w.send(2, Buffer.alloc(600), { fin: false }); w.send(0, Buffer.alloc(600)); }, 1009],
    ["one-byte close", (w) => w.send(8, Buffer.from([3])), 1002],
  ];
  for (const [name, act, code] of cases) {
    const w = await raw(srv.port, {});
    act(w);
    assert.equal(await w.closeCode(), code, name);
  }
  assert.equal(srv.got.length, 0);
  srv.close();
});

test("close: theirs answered with their code; the socket ends", async () => {
  const srv = await server();
  const w = await raw(srv.port, {});
  w.send(8, Buffer.from([0x0f, 0xa0, ...Buffer.from("bye")]));   // 4000
  assert.equal(await w.closeCode(), 4000);
  const t = Date.now();
  while (!w.ended && Date.now() - t < 2000) await sleep(5);
  assert.ok(w.ended);
  const w2 = await raw(srv.port, {});
  w2.send(8);                                                        // no code
  assert.equal(await w2.closeCode(), 1005);
  await sleep(20);
  assert.deepEqual(srv.closes.map(([c]) => c), [4000, 1005]);
  srv.close();
});
