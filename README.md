# Fluffy's CI infrastructure

The infrastructure behind [Fluffy Linux](https://github.com/fluffy-linux/fluffy)'s
CI: GitHub (the organization's repositories, their settings and rulesets),
Buildkite (cluster, queues, pipelines, schedules) and the host tools CI's
agents are provisioned with.  `main` is what is deployed: apply from it,
after merging.  The commands below run from this repository's root.

Fluffy's Buildkite agents run on GitHub-hosted runners, started by the
fluffy repository's workflow (`.github/workflows/buildkite-agent.yml` and
`ci/` there), which provision each runner from this repository's
`packer/provision.sh`.  CI ran on GCP spot VMs from 2026-11-23 to
2026-11-27, and on Azure before that; both setups are in the history (GCP's
resources were destroyed on 2026-11-29).  This repository was split out of
`fluffy/infra/` on 2026-11-24, history included.

No credentials live in this repository.  Terraform's tokens come from your
local password store, and its state from a store of its own (below).

- `packer/`: `provision.sh` installs the agents' host tools (Fluffy's
  host-build tools, `/sw/bash`, ctypes.sh, ORAS and the Buildkite agent),
  at the versions `agent.pkr.hcl` pins; `files/` holds what it installs.
  The image build in `agent.pkr.hcl` and the GCP-only files are leftovers
  of the GCP agents.
- `terraform/`:
  - GitHub (`github.tf`): every fork (`repos.auto.tfvars.json`: its git
    upstream or, for imports that aren't git, its source), with its
    description, settings and `upstream` property; the organization's own
    repositories, fluffy and this one, and `infra-state` (private: the
    encrypted state, below); and Actions, on only in fluffy, for its own
    workflows. Pull requests are off everywhere too, by
    `scripts/no-pull-requests`, since the provider can't set that yet.
    A new fork: add it to `repos.auto.tfvars.json`, apply, run
    `scripts/no-pull-requests`, then `mkmirror.sh`;
  - rulesets (`rulesets.tf`), the same on every repository: tags are never
    moved or deleted, `fluffy/**` branches never deleted or force-pushed,
    fluffy's and this repository's working branches never deleted and
    force-pushed only by organization admins.  For a deliberate rewrite of
    history: `scripts/tf apply -var rulesets_enforcement=disabled`, then
    apply again without it;
  - Buildkite (`buildkite.tf`): the cluster; the queues `mufasa` (the
    cluster's default, empty), `gha`, `gha-promote` and `mirror`; the
    pipelines `fluffy`, `mirror` and `fluffy-gc` (the binary cache's
    garbage collector); and the mirror's daily and the garbage collector's
    weekly schedules. Agent tokens aren't managed here, so their values
    never enter Terraform's state; they are the fluffy repository's
    Actions secrets.

Nothing persists on the agents. swctl fetches unchanged recipes' images
from the binary cache, the public package `ghcr.io/fluffy-linux/sw`, and
publishes new ones there with the runner job's own `GITHUB_TOKEN` (the
fluffy repository has Admin on that package, set by hand in its settings:
GitHub has no API for it).

## Apply

`scripts/tf plan` and `scripts/tf apply` (any terraform arguments). The
wrapper runs terraform in `terraform/` with:

- the GitHub and Buildkite tokens from the local password store (`pass`):
  `fluffy/github-terraform-token`, a classic token with `admin:org` and
  `repo` but not `delete_repo` (so GitHub refuses to delete a repository),
  and `fluffy/buildkite-terraform-token`, with GraphQL access and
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
