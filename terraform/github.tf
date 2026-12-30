# The fluffy-linux forks: which exist (repos.auto.tfvars.json).  Where each
# comes from is in the fluffy repository, mirror/remotes, which its mirror
# sync reads; a fork that only one of the two lists has fails its sync.
# The git side (the mirror, branches, tags, the default branch
# fluffy/<tag>) is mirror/mkmirror's there.  A new fork: its name here,
# apply; its section there; then mirror/mkmirror.
#
# Two guards against losing a repository: prevent_destroy (a plan that
# would destroy one fails) and archive_on_destroy (a destroy would archive,
# not delete).  Terraform's GitHub App (fluffy-infra) could delete one:
# GitHub has no App permission that administers without deleting.  To
# stop managing a repository without touching it, use a removed block with
# destroy = false.

variable "repos" {
  description = "Every fluffy-linux fork, by repository name."
  type        = set(string)
}

resource "github_repository" "fork" {
  for_each    = var.repos
  name        = each.key
  description = "${each.key}, modified for Fluffy Linux"
  visibility  = "public"

  has_issues        = false
  has_projects      = false
  has_wiki          = false
  has_downloads     = false
  has_pull_requests = false

  archive_on_destroy = true

  lifecycle {
    prevent_destroy = true
  }
}

# Where each fork comes from was the organization's custom property
# "upstream" until 2026-12-30 (now mirror/remotes).  Forgotten, not
# destroyed: deleting the property itself, in the organization's settings,
# takes all its values along.
removed {
  from = github_repository_custom_property.upstream

  lifecycle {
    destroy = false
  }
}

# The own repositories' GitHub Pages, by repository: its domain.  fluffy's,
# Fluffy in the browser: its orphan branch pages, as it is, at
# try.libfluffy.so (the user's domain, verified 2026-12-16; pages.tf).
# light's, Fluffy Linux Light: its branch pages, fluffy's with its own
# CNAME, at light.libfluffy.so (the user's CNAME light, 2026-12-20).
locals {
  own_pages = {
    fluffy = "try.libfluffy.so"
    light  = "light.libfluffy.so"
  }
}

# The organization's own repositories (not forks): their settings, under
# the same guards.
resource "github_repository" "own" {
  for_each = {
    fluffy = "Fluffy Linux"
    infra  = "The infrastructure behind Fluffy"
    # Fluffy Linux Light in the browser (the user, 2026-12-20: a host of
    # its own, "cleaner to use", so it installs as an app of its own):
    # its branch pages is fluffy's, with its own CNAME (pages.tf).
    light = "Fluffy Linux Light in the browser: fluffy's branch pages at light.libfluffy.so"
    # The linker of wasm64's programs, ours: Rust, its crates vendored, so a
    # repository, as the forks of other Rust programs have theirs.
    wasm64-ld = "The linker of Fluffy's programs compiled to WebAssembly"
  }
  name        = each.key
  description = each.value
  visibility  = "public"

  has_issues        = false
  has_projects      = false
  has_wiki          = false
  has_downloads     = false
  has_pull_requests = false

  archive_on_destroy = true

  # Its GitHub Pages, when it has a domain in local.own_pages: its branch
  # pages, HTTPS enforced.
  dynamic "pages" {
    for_each = contains(keys(local.own_pages), each.key) ? [local.own_pages[each.key]] : []
    content {
      build_type = "legacy"
      cname      = pages.value
      source {
        branch = "pages"
        path   = "/"
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Terraform's own state, as a backup: the git remote of the pass store
# scripts/tf keeps it in (~/.local/share/fluffy-infra-state), so it holds
# only that store's GPG-encrypted state and its history.  Private, and
# never anything else: the store with the tokens has no remote at all.
resource "github_repository" "infra_state" {
  name        = "infra-state"
  description = "Terraform state of fluffy-linux/infra, GPG-encrypted (a pass store)"
  visibility  = "private"

  has_issues        = false
  has_projects      = false
  has_wiki          = false
  has_downloads     = false
  has_pull_requests = false

  archive_on_destroy = true

  lifecycle {
    prevent_destroy = true
  }
}

# GitHub Actions only in the fluffy repository, and only its own workflows
# (no third-party actions): the one workflow there starts a Buildkite agent
# for one CI job of Fluffy's (the gha queue; see buildkite.tf).  The forks
# have none, so no upstream workflow ever runs.  Until 2026-11-27 Actions
# was off everywhere.
resource "github_actions_organization_permissions" "org" {
  enabled_repositories = "selected"
  allowed_actions      = "local_only"
  enabled_repositories_config {
    repository_ids = [github_repository.own["fluffy"].repo_id]
  }
}

# The repository's own switch, which the organization's alone doesn't turn
# on, with the same rule: its own workflows only.
resource "github_actions_repository_permissions" "fluffy" {
  repository      = github_repository.own["fluffy"].name
  enabled         = true
  allowed_actions = "local_only"
}

