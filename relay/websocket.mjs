// The relay's WebSocket (RFC 6455), server side, as much as Wisp needs:
// the handshake, binary messages (fragmented or not), ping, pong and
// close.  Our own rather than the `ws` package: Node has a WebSocket
// client but no server, and a mirrored `ws` (every source a mirrored git
// repository) would be a fork, a mirror and an npm install for about two
// hundred lines; these are tested in test/websocket.test.mjs.
//
// No extensions (permessage-deflate is never agreed, so a frame with a
// reserved bit set is an error), no subprotocol, no text messages (Wisp
// is binary: a text message closes the connection, 1003).  A message is
// at most `maxMessage` bytes, checked from the frame's header before its
// payload is buffered (1009).
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CONTINUATION = 0, TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10;

// A refusal before the WebSocket exists: a plain HTTP response, then the
// socket ends.  (A browser's page never sees the status; the relay's log
// does.)
export function refuse(socket, status, text, headers = {}) {
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n${extra}\r\n`);
}

// The handshake (RFC 6455 4.2.1), on http.Server's "upgrade": a GET with
// Upgrade: websocket, Connection: upgrade, a 16-byte Sec-WebSocket-Key and
// version 13 (anything else: 426 with the version we speak).  The Origin
// is the caller's business (it is policy).  Returns the WebSocket, or null
// after refusing.
export function accept(req, socket, head, { maxMessage }) {
  const tokens = (h) => (h ?? "").toLowerCase().split(",").map((t) => t.trim());
  const key = req.headers["sec-websocket-key"] ?? "";
  if (req.method !== "GET" || !tokens(req.headers.upgrade).includes("websocket")
    || !tokens(req.headers.connection).includes("upgrade")
    || Buffer.from(key, "base64").length !== 16) {
    refuse(socket, 400, "Bad Request");
    return null;
  }
  if (req.headers["sec-websocket-version"] !== "13") {
    refuse(socket, 426, "Upgrade Required", { "Sec-WebSocket-Version": "13" });
    return null;
  }
  const answer = crypto.createHash("sha1").update(key + GUID).digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
    + `Sec-WebSocket-Accept: ${answer}\r\n\r\n`);
  return new WebSocket(socket, head, maxMessage);
}

// A frame from the server: never masked, never fragmented.
function frame(op, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return [head, payload];
}

// One WebSocket.  Events: "message" (a Buffer: one whole binary message),
// "drain" (the socket's), "close" (code, why: once, when the socket is
// gone).  send() returns false when the socket's buffer is past its high
// water mark (wait for "drain"); bufferedAmount is that buffer's size;
// pause() and resume() stop and restart reading (TCP's own backpressure on
// the client).
class WebSocket extends EventEmitter {
  constructor(socket, head, maxMessage) {
    super();
    this.socket = socket;
    this.maxMessage = maxMessage;
    this.closing = false;       // our close frame sent: read nothing more but theirs
    this.gone = false;          // "close" emitted
    this.code = 1006;           // the close code reported (1006: no close frame)
    this.why = "connection lost";
    this.chunks = [];           // unread bytes, as received
    this.have = 0;
    this.parts = [];            // a fragmented message's frames so far
    this.partBytes = 0;
    socket.setNoDelay(true);
    socket.on("data", (d) => this.receive(d));
    socket.on("drain", () => this.emit("drain"));
    socket.on("error", () => {});
    socket.on("close", () => this.gone || this.finish());
    if (head?.length) queueMicrotask(() => this.receive(head));
  }

  get bufferedAmount() { return this.socket.writableLength; }
  pause() { this.socket.pause(); }
  resume() { this.socket.resume(); }

  send(payload) {
    if (this.closing || this.gone) return false;
    const [h, p] = frame(BINARY, payload);
    this.socket.cork();
    this.socket.write(h);
    const ok = this.socket.write(p);
    this.socket.uncork();
    return ok;
  }

  ping() {
    if (!this.closing && !this.gone) this.socket.write(Buffer.concat(frame(PING, Buffer.alloc(0))));
  }

  // Our close: the frame (code, and why, at most 123 bytes), then we read
  // nothing but their answering close; the socket ends then, or after 5 s
  // without one.
  close(code, why = "") {
    if (this.closing || this.gone) return;
    this.closing = true;
    this.code = code;
    this.why = why;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code);
    this.socket.end(Buffer.concat(frame(CLOSE, Buffer.concat([body, Buffer.from(why).subarray(0, 123)]))));
    this.timer = setTimeout(() => this.socket.destroy(), 5000);
    this.timer.unref?.();
  }

  // Gone at once, without a close frame (a socket that won't drain).
  destroy(why) {
    if (!this.gone) { this.why = why; this.socket.destroy(); }
  }

  finish() {
    this.gone = true;
    clearTimeout(this.timer);
    this.socket.destroy();
    this.emit("close", this.code, this.why);
  }

  // The first n unread bytes (n <= have): one chunk's own bytes when it
  // holds them, else the chunks that do, joined.
  peek(n) {
    if (this.chunks[0].length >= n) return this.chunks[0];
    let k = 0, got = 0;
    while (got < n) got += this.chunks[k++].length;
    const joined = Buffer.concat(this.chunks.slice(0, k), got);
    this.chunks.splice(0, k, joined);
    return joined;
  }

  // The same, consumed.
  take(n) {
    if (n === 0) return Buffer.alloc(0);
    const out = this.peek(n).subarray(0, n);
    if (this.chunks[0].length > n) this.chunks[0] = this.chunks[0].subarray(n);
    else this.chunks.shift();
    this.have -= n;
    return out;
  }

  receive(d) {
    if (this.gone) return;
    this.chunks.push(d);
    this.have += d.length;
    // A frame: FIN, RSV1-3, opcode; MASK, length (7, 7+16 or 7+64 bits);
    // the mask key; the payload.
    while (this.have >= 2) {
      const b = this.peek(Math.min(this.have, 14));
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let n = b[1] & 0x7f, off = 2;
      if (n === 126) { if (this.have < 4) return; n = b.readUInt16BE(2); off = 4; }
      else if (n === 127) {
        if (this.have < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessage)) return this.fail(1009, "message too big");
        n = Number(big); off = 10;
      }
      if (b[0] & 0x70) return this.fail(1002, "reserved bits set");
      if (!masked) return this.fail(1002, "unmasked frame");
      const control = op >= 8;
      if (![CONTINUATION, TEXT, BINARY, CLOSE, PING, PONG].includes(op)) return this.fail(1002, `opcode ${op}`);
      if (control && (!fin || n > 125)) return this.fail(1002, "bad control frame");
      if (!control && this.partBytes + n > this.maxMessage) return this.fail(1009, "message too big");
      if (this.have < off + 4 + n) return;
      const mask = Buffer.from(this.take(off + 4).subarray(off));
      const p = Buffer.from(this.take(n));
      for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      this.emit("frame");
      if (op === CLOSE) return this.closed(p);
      if (op === PING) { if (!this.closing) this.socket.write(Buffer.concat(frame(PONG, p))); continue; }
      if (op === PONG || this.closing) continue;
      if (op === TEXT) return this.fail(1003, "text message");
      if ((op === CONTINUATION) !== (this.parts.length > 0)) return this.fail(1002, "bad fragmentation");
      this.parts.push(p);
      this.partBytes += p.length;
      if (fin) {
        const m = this.parts.length === 1 ? p : Buffer.concat(this.parts);
        this.parts = [];
        this.partBytes = 0;
        this.emit("message", m);
        if (this.gone || this.closing) return;
      }
    }
  }

  // Their close: answered with their code (or 1000), and the socket ends.
  closed(p) {
    if (p.length === 1) return this.fail(1002, "bad close frame");
    const code = p.length >= 2 ? p.readUInt16BE(0) : 1005;
    if (!this.closing) {
      this.closing = true;
      this.code = code;
      this.why = "client closed";
      const body = Buffer.alloc(2);
      body.writeUInt16BE(code === 1005 ? 1000 : code);
      this.socket.end(Buffer.concat(frame(CLOSE, code === 1005 ? Buffer.alloc(0) : body)));
    }
    this.finish();
  }

  fail(code, why) {
    this.close(code, why);
    this.chunks = [];
    this.have = 0;
  }
}
