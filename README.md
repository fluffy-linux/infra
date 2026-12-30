# Fluffy's CI infrastructure

The infrastructure behind [Fluffy Linux](https://github.com/fluffy-linux/fluffy)'s
CI: GitHub (the organization's repositories, their settings and rulesets),
Buildkite (cluster, queues, pipelines, schedules) and the host tools CI's
agents are provisioned with.  `main` is what is deployed: apply from it,
after merging.  The commands below run from this repository's root.

Fluffy's Buildkite agents run on GitHub-hosted runners, started by the
fluffy repository's workflow (`.github/workflows/buildkite-agent.yml` and
`ci/` there), which provision each runner from this repository's
`provision/provision.sh`.  CI ran on GCP spot VMs from 2026-11-23 to
2026-11-27, and on Azure before that; both setups are in the history (GCP's
resources were destroyed on 2026-11-29).  This repository was split out of
`fluffy/infra/` on 2026-11-24, history included.

No credentials live in this repository.  Terraform's tokens come from your
local password store, and its state from a store of its own (below).

- `provision/`: `provision.sh` installs the runners' host tools (Fluffy's
  host-build tools, `/sw/bash`, ctypes.sh, ORAS and the Buildkite agent
  package), at the versions in `versions`.
- `mirror/`: where every fork comes from (`remotes`, in git's config
  format), and what keeps it current each night: `mirror`, which follows
  a git upstream, a Subversion repository (by git-svn; its people in
  `authors/`) or a page of release tarballs (`releases.py`; a project's
  authors, old releases found elsewhere and gaps in `releases/`).
  `mkmirror NAME [TAG]` sets a new fork up from a computer, and
  `copies.py` finds releases upstream no longer has.  What can't be
  decided by a script stops that fork's job alone, with an annotation.
- `terraform/`:
  - GitHub (`github.tf`): every fork (one for each section of
    `mirror/remotes`), with
    its description and settings; the organization's own
    repositories, fluffy and this one, and `infra-state` (private: the
    encrypted state, below); and Actions, on only in fluffy, for its own
    workflows. Pull requests are off everywhere too (`has_pull_requests`).
    A new fork: a section in `mirror/remotes`, apply, then
    `mirror/mkmirror`;
  - rulesets (`rulesets.tf`), the same on every repository: tags are never
    moved or deleted; `fluffy/**` branches, fluffy's and this repository's
    working branches never deleted, and force-pushed only by repository
    admins, so not by the mirror sync.  To lift the rest for a deliberate
    rewrite of history: `scripts/tf apply -var
    rulesets_enforcement=disabled`, then apply again without it;
  - Buildkite (`buildkite.tf`): the cluster; the queues `mufasa` (the
    cluster's default, empty), `gha`, `gha-promote` and `mirror`; the
    pipelines `fluffy`, `mirror` and `gc` (the binary cache's
    garbage collector); and the mirror's and the garbage collector's
    daily schedules. Agent tokens aren't managed here, so their values
    never enter Terraform's state; they are the fluffy repository's
    Actions secrets;
  - the mirror App's installation (`mirror-app.tf`): the repositories the
    mirror sync's GitHub App is installed on, exactly the forks of
    `mirror/remotes`, once its installation id is in
    `mirror-app.auto.tfvars.json` (below).

- `relay/`: the Wisp relay that carries the network of Fluffy's page at
  https://try.libfluffy.so and https://light.libfluffy.so, on Fly.io (below,
  "The relay"), deployed by `scripts/relay-deploy`.

Nothing persists on the agents. swctl fetches unchanged recipes' images
from the binary cache, the public package `ghcr.io/fluffy-linux/sw`, and
publishes new ones there with the runner job's own `GITHUB_TOKEN` (the
fluffy repository has Admin on that package, set by hand in its settings:
GitHub has no API for it).

## The mirror App

The mirror sync (`mirror/`, on the Buildkite
`mirror` queue) pushes to the forks with a GitHub App's installation
tokens, one per job, minted on the runner (the fluffy repository's
`ci/mirror-token`; its NOTES.md, "Mirror sync", has the design).  The App
is made by hand, once, in this order:

1. Create it in the organization's settings (Developer settings, GitHub
   Apps, New GitHub App): any name and homepage URL; webhook off;
   repository permissions Contents: read and write, Workflows: read and
   write, Metadata: read-only, and nothing else; installable "Only on this
   account".  Note its App ID, and generate a private key (a `.pem` file).
2. Install it on the organization, "Only select repositories", choosing
   any one fork (never fluffy, infra or infra-state).  The installation's
   settings URL ends in its id.
3. Here: `terraform/mirror-app.auto.tfvars.json`, holding
   `{"mirror_app_installation_id": "<id>"}`, committed and merged to main,
   then `scripts/tf apply`.  The plan adds one resource,
   `github_app_installation_repositories.mirror`, with every fork; from
   then on, a fork added to `mirror/remotes` joins the
   installation at the same apply.
4. The fluffy repository's Actions secrets, typed at the prompt or read
   from the file, never on a command line: `gh secret set MIRROR_APP_ID
   --repo fluffy-linux/fluffy`, `gh secret set MIRROR_APP_PRIVATE_KEY
   --repo fluffy-linux/fluffy < key.pem` and `gh secret set
   MIRROR_APP_INSTALLATION_ID --repo fluffy-linux/fluffy` (optional: the
   App's only installation is looked up without it).  Keep the key in
   the password store (`pass insert -m fluffy/mirror-app-key < key.pem`)
   and shred the file.
5. Cancel the `mirror` builds still waiting from before the queue had
   agents, then merge the fluffy side into 🐶 (only after step 4: without
   the secrets each agent run fails, and the scaler keeps starting more
   while jobs wait).  Start a `mirror` build to try it; the scaler starts
   its agents within 15 minutes.

## The pages App

Fluffy Linux Light's site is the light repository's `pages` branch,
served at light.libfluffy.so: fluffy's `pages` with its own `CNAME`.
`scripts/pages-sync CLONE` brings it up to fluffy's after each push of
fluffy's `pages`: it pushes those commits as they are to light's
`upstream` branch and has GitHub merge `upstream` into `pages`, so the
merge commit is the fluffy-pages App's, signed by GitHub.

The App is made by hand once:

1. New GitHub App on fluffy-linux, named fluffy-pages: no webhook,
   repository permissions Contents read and write (Metadata read comes
   with it), installable only on this account.
2. Install it on the light repository alone.  Put the installation's id
   (the number in its settings URL) in
   `terraform/pages-app.auto.tfvars.json` as
   `{"pages_app_installation_id": "..."}`, and the App's id and the
   installation's in `scripts/github-app-token`.
3. Generate a private key; `pass insert -m fluffy/pages-app-key <
   key.pem`, and shred the file.

## Apply

`scripts/tf plan` and `scripts/tf apply` (any terraform arguments). The
wrapper runs terraform in `terraform/` with:

- GitHub as the fluffy-infra GitHub App: an hour's installation token
  that `scripts/github-app-token` mints from the App's key in the local
  password store (`pass`, `fluffy/infra-app-key`).  The App (made by hand,
  installable only on this account, installed on all repositories, no
  webhook) has repository Administration and Custom properties read and
  write, Metadata read, and organization Administration read and write.
  The mirror App's installation alone uses a user's token,
  `fluffy/github-terraform-token` (classic, `admin:org` and `repo`): GitHub
  lets no App change another App's installation;
- the Buildkite token from the same store,
  `fluffy/buildkite-terraform-token`, with GraphQL access and
  `read_organizations`, `read_pipelines`, `write_pipelines`,
  `read_clusters`, `write_clusters`, `read_teams`.  That store never
  leaves the machine;
- the state from a pass store of its own, `~/.local/share/fluffy-infra-state`
  (override with `FLUFFY_TF_STATE_STORE`), entry `terraform-state`,
  GPG-encrypted.  The wrapper decrypts it into the runtime directory
  (memory only) for the run, stores it back when terraform changed it and
  removes the plain copy.  That store, and only it, has a git remote, the
  private repository `fluffy-linux/infra-state`, to which the wrapper
  pushes a changed state as it stores it (a few tries); if the push still
  fails, the run fails and says how to push by hand:

  ```
  PASSWORD_STORE_DIR=~/.local/share/fluffy-infra-state pass git push
  ```

Another operator: their own tokens under the same names in their own
password store, a clone of `infra-state` as their state store, and their
GPG key added as a recipient (`PASSWORD_STORE_DIR=… pass init <id> <id>…`
re-encrypts the state for every listed key).  Never a shared key.

`scripts/tf plan -refresh=false` takes seconds; a full plan reads every
GitHub resource back first (about 600), which takes minutes.

## The relay

Fluffy's page runs a machine in the browser whose network is the Unkernel
SDK's user-mode stack; a browser has no sockets, so the stack sends each of
the guest's TCP connections over one WebSocket, in the Wisp v1 protocol, to
the relay at `wss://relay.libfluffy.so/`, which opens the real connection
if its policy allows it (the user, 2026-12-16: "Fly.io it is then").  Our
own code, since the policy is the point: Node's standard library and
nothing else (`relay/websocket.mjs`, the WebSocket; `relay/wisp-relay.mjs`,
Wisp and the policy; `relay/main.mjs`, the deployed entry), in Node's
official image, pinned by digest (`relay/Dockerfile`), on one Fly machine
(`relay/fly.toml`).

The policy, each rule's reason in `wisp-relay.mjs`: the WebSocket's Origin
`https://try.libfluffy.so` or `https://light.libfluffy.so`; TCP to port 443 of `ghcr.io` and
`pkg-containers.githubusercontent.com` alone (what `swctl upgrade` needs),
by name, never an address; every address the name resolves to public
unicast, IPv4 and IPv6, checked by the relay, which connects to the
addresses it checked; per WebSocket at most 32 streams and 1 GiB, per
client (Fly-Client-IP; IPv6 by /64) at most 4 WebSockets at once and 2 GiB
a UTC day; the whole relay at most 3 GiB a day (the costs, below).  A
refused stream is a Wisp CLOSE (0x48 blocked, 0x49 throttled, ...), which
the guest sees as a reset; a refused WebSocket an HTTP 403, 429 or 503,
which the guest sees as no network.  The day's counts live on a volume
(`/data/relay/budget.json`: today's alone, each client's by address), so
that they outlast the machine's stops.

The log, one line per refusal and one per WebSocket closed (its streams,
bytes and seconds), never a payload, a client by its network alone (IPv4
/24, IPv6 /48: enough to see abuse from one place and block it):

```
FLY_API_TOKEN=$(pass show fluffy/fly-token | head -1) flyctl logs -a fluffy-relay
```

The tests (Node 26; openssl makes the TLS test's certificate), the SDK's
own Wisp client among them when `UNKERNEL` names a checkout of the
Unkernel fork's `fluffy/v0.3.0-261211-8c60aa6`:

```
cd relay && UNKERNEL=<the fork's checkout> node --test test/
```

### Deploying

The app `fluffy-relay` is made (the user's, in the organization
`toushun`), and its deploy token is in the password store,
`fluffy/fly-token` (deploy-scoped: this app alone).  With `flyctl` and
docker on the path:

1. `scripts/relay-deploy`: builds the image with the local docker, pushes
   it to Fly's registry and starts the one machine.  The first deploy also
   makes the volume `relay_state` (1 GB) and the app's addresses (a shared
   IPv4 and an IPv6, both free).
2. The domain, once: `FLY_API_TOKEN=$(pass show fluffy/fly-token | head -1)
   flyctl certs add relay.libfluffy.so -a fluffy-relay` prints the DNS
   record to add at the registrar (a CNAME `relay` to the app's target,
   `egzzq6g.fluffy-relay.fly.dev` when the app was made); `flyctl certs
   show relay.libfluffy.so -a fluffy-relay` says when the certificate is
   issued.  Then `curl https://relay.libfluffy.so/healthz` answers `ok`.
3. The page's side is the loader's, on the fluffy repository's branch
   `pages`: its network spec, `wss://relay.libfluffy.so/`.

A later change: merge to main, then `scripts/relay-deploy` again.  A
rollback: `FLY_API_TOKEN=... flyctl releases -a fluffy-relay --image`
lists the releases' images, and `scripts/relay-deploy --image <one>`
deploys an earlier one (or `scripts/relay-deploy` from an earlier commit).

### Costs

Fly's prices (docs.fly.io/about/pricing, 2026-12-16): its Free plan has $1
of credit without a card, then $5 of usage a month once a card is added.
What the relay uses of it:

- the machine, shared-cpu-1x with 256 MB: $2.19 a month were it never
  stopped, billed by the second while it runs; it stops when no
  WebSocket is left (the relay closes one idle for 5 minutes), so it runs
  while pages are open;
- stopped, its root file system: $0.15 a GB a month (the image is 180 MB:
  about $0.03);
- the volume, 1 GB: $0.15 a month, always;
- egress, to the browsers: $0.02/GB from North America and Europe,
  $0.04 from Asia Pacific, Oceania and South America, $0.12 from Africa
  and India (inbound, the registry's answers, is free).  The relay's day,
  3 GiB, makes that at most 100 GB in a 31-day month: $2.00 at $0.02, so
  with the machine never stopped ($2.23 in such a month) and the volume
  and image, the whole day spent every day stays under $5 ($4.41); at
  $0.04 it is $6.40, at $0.12 $14.39 (Fly prices egress by region; where
  the browsers are decides which);
- free: the shared IPv4, IPv6, the certificate (the first 10), the
  builders (unused: it is built here).

