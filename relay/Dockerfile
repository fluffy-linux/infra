# The relay's image (scripts/relay-deploy builds it here, with the local
# docker): Node's official image, pinned by digest (an infra service, not
# Fluffy: Node 26.15.0 on Alpine 3.25, docker-node b2c4882), and the
# relay's three files, root's and read-only to the relay; no npm, nothing
# installed.  Fly has no read-only root file system; the relay writes
# only its budget, on the volume.
FROM node:26.15.0-alpine3.25@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3
WORKDIR /relay
COPY websocket.mjs wisp-relay.mjs main.mjs ./
# Root at first, for its directory on the volume alone; main.mjs then
# becomes node (1000) for good, before the relay is loaded.
CMD ["node", "main.mjs"]
