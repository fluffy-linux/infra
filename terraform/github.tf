# The fluffy-linux forks: which exist, their description and their
# upstream property, from var.repos (repos.auto.tfvars.json).  The git side
# (the mirror, branches, tags, the default branch fluffy/<tag>, the
# release tarball) stays scripts/mkmirror.sh's.  A new fork: add it to
# repos.auto.tfvars.json and apply, then run scripts/mkmirror.sh.
#
# Two guards against losing a repository: prevent_destroy (a plan that
# would destroy one fails) and archive_on_destroy (a destroy would archive,
# not delete).  Terraform's GitHub App (fluffy-infra) could delete one:
# GitHub has no App permission that administers without deleting.  To
# stop managing a repository without touching it, use a removed block with
# destroy = false.

variable "repos" {
  description = <<-EOT
    Every fluffy-linux fork, by repository name: upstream, its git
    upstream (becomes the upstream property, which the mirror sync
    follows), or source, where an import that isn't git comes from
    (Fossil, release tarballs, the Translation Project).
  EOT
  type = map(object({
    upstream = optional(string)
    source   = optional(string)
  }))
  validation {
    condition     = alltrue([for r in var.repos : (r.upstream == null) != (r.source == null)])
    error_message = "Each repo needs exactly one of upstream or source."
  }
}

resource "github_repository" "fork" {
  for_each    = var.repos
  name        = each.key
  description = "Modified version of ${coalesce(each.value.upstream, each.value.source)}"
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

resource "github_repository_custom_property" "upstream" {
  for_each       = { for name, r in var.repos : name => r if r.upstream != null }
  repository     = github_repository.fork[each.key].name
  property_name  = "upstream"
  property_type  = "url"
  property_value = [each.value.upstream]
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

