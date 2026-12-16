// The deployed relay (Dockerfile's command): wisp-relay.mjs with the
// policy as it is written there, on port 8080 (fly.toml's internal_port;
// Fly's proxy ends TLS for relay.libfluffy.so and passes the WebSocket
// on), its daily budget on the Fly volume at /data.  No settings: the
// policy is the code.
//
// It starts as root for one thing: the volume is mounted root's, and the
// relay, user node (uid and gid 1000 in Node's image), needs a directory
// of its own there.  Made, then root is dropped for good before anything
// else is loaded or listens.
import fs from "node:fs";

const STATE = "/data/relay";
const NODE = 1000;
if (process.getuid() !== 0) throw new Error("main.mjs starts as root (to own its state on the volume), then runs as node");
fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
fs.chownSync(STATE, NODE, NODE);
process.setgroups([]);
process.setgid(NODE);
process.setuid(NODE);

const { createRelay } = await import("./wisp-relay.mjs");
const relay = createRelay({ state: STATE });
relay.listen(8080, () => console.log("relay listening on 8080"));

// Fly stops an idle machine (fly.toml's kill_signal, SIGTERM; SIGINT
// too, by hand): the open WebSockets closed, the budget saved, then out
// once they are gone (or after 3 s; kill_timeout is 5).
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.once(sig, () => {
    console.log(`${sig}: stopping`);
    relay.stop();
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
