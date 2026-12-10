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
- `terraform/`:
  - GitHub (`github.tf`): every fork (`repos.auto.tfvars.json`: its git
    upstream or, for imports that aren't git, its source), with its
    description, settings and `upstream` property; the organization's own
    repositories, fluffy and this one, and `infra-state` (private: the
    encrypted state, below); and Actions, on only in fluffy, for its own
    workflows. Pull requests are off everywhere too, by
    `scripts/no-pull-requests`, since the provider can't set that yet.
    A new fork: add it to `repos.auto.tfvars.json`, apply, run
    `scripts/no-pull-requests`, then `scripts/mkmirror.sh`;
  - rulesets (`rulesets.tf`), the same on every repository: tags are never
    moved or deleted, `fluffy/**` branches never deleted or force-pushed,
    fluffy's and this repository's working branches never deleted and
    force-pushed only by organization admins.  For a deliberate rewrite of
    history: `scripts/tf apply -var rulesets_enforcement=disabled`, then
    apply again without it;
  - Buildkite (`buildkite.tf`): the cluster; the queues `mufasa` (the
    cluster's default, empty), `gha`, `gha-promote` and `mirror`; the
    pipelines `fluffy`, `mirror` and `gc` (the binary cache's
    garbage collector); and the mirror's daily and the garbage collector's
    weekly schedules. Agent tokens aren't managed here, so their values
    never enter Terraform's state; they are the fluffy repository's
    Actions secrets;
  - the mirror App's installation (`mirror-app.tf`): the repositories the
    mirror sync's GitHub App is installed on, exactly the forks of
    `repos.auto.tfvars.json`, once its installation id is in
    `mirror-app.auto.tfvars.json` (below).

Nothing persists on the agents. swctl fetches unchanged recipes' images
from the binary cache, the public package `ghcr.io/fluffy-linux/sw`, and
publishes new ones there with the runner job's own `GITHUB_TOKEN` (the
fluffy repository has Admin on that package, set by hand in its settings:
GitHub has no API for it).

## The mirror App

The mirror sync (the fluffy repository's `mirror/`, on the Buildkite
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
   then on, a fork added to `repos.auto.tfvars.json` joins the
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
  private repository `fluffy-linux/infra-state`; after an apply that
  changed the state, back it up:

  ```
  PASSWORD_STORE_DIR=~/.local/share/fluffy-infra-state pass git push
  ```

Another operator: their own tokens under the same names in their own
password store, a clone of `infra-state` as their state store, and their
GPG key added as a recipient (`PASSWORD_STORE_DIR=… pass init <id> <id>…`
re-encrypts the state for every listed key).  Never a shared key.

`scripts/tf plan -refresh=false` takes seconds; a full plan reads every
GitHub resource back first (about 600), which takes minutes.
