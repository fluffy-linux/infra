# Fluffy in the browser on GitHub Pages (the user, 2026-12-15: the page
# on GitHub Pages, the heavy images on Hugging Face; "it could go in
# fluffy repo on an orphan Branch ... I think of infra more of 'I build
# the house you bring the furniture'"): the fluffy repository's Pages,
# served from its orphan branch pages, at https://try.libfluffy.so (the
# user, 2026-12-15; under the organization's site, libfluffy.so, below).
# Pages itself is turned on (github.tf, the fluffy repository's pages
# block) once the first deploy has made the branch: GitHub turns Pages on
# only for a branch that exists.
# The furniture is the fluffy repo's: ci/pages makes the site from the
# signed world main.unkernel (the page, Unkernel's kernel and its SDK,
# their images unpacked) and pushes it as one fresh commit on pages; its
# steps are .buildkite/pages.yml.  The house is here: Pages, the
# pipeline that runs it, the key it pushes with, and the guard that keeps
# that key to pages.

# The key the pages pipeline pushes with: a deploy key of the fluffy
# repository, write.  A deploy key can't be held to one branch, so
# github_repository_ruleset.fluffy_pages_only keeps it to pages.  Its
# private half is in this state (GPG-encrypted, scripts/tf) and in the
# cluster secret PAGES_DEPLOY_KEY, which only the pages pipeline's jobs
# on the gha queue may read.  Rotated by tainting tls_private_key.pages.
resource "tls_private_key" "pages" {
  algorithm = "ED25519"
}

resource "github_repository_deploy_key" "pages" {
  repository = github_repository.own["fluffy"].name
  title      = "pages: the Buildkite pages pipeline (infra terraform/pages.tf)"
  key        = tls_private_key.pages.public_key_openssh
  read_only  = false
}

resource "buildkite_cluster_secret" "pages_deploy_key" {
  cluster_id  = buildkite_cluster.default.uuid
  key         = "PAGES_DEPLOY_KEY"
  description = "The fluffy repository's deploy key (write, held to its pages branch by a ruleset), for the pages pipeline"
  value       = tls_private_key.pages.private_key_openssh
  policy = yamlencode([{
    cluster_queue_id = buildkite_cluster_queue.gha.uuid
    pipeline_id      = buildkite_pipeline.pages.uuid
  }])
}

# Only an admin updates any branch of fluffy but pages: the deploy key
# above may push pages alone.  Nothing else pushes fluffy's branches
# (CI pushes none: images and worlds go to the registry); the user, and
# anything pushing as the user, is an admin (role 5, as
# own_branches_history: an App sees OrganizationAdmin's id as null).
resource "github_repository_ruleset" "fluffy_pages_only" {
  repository  = github_repository.own["fluffy"].name
  name        = "branches but pages: updated by admins only (the pages deploy key)"
  target      = "branch"
  enforcement = var.rulesets_enforcement

  conditions {
    ref_name {
      include = ["~ALL"]
      exclude = ["refs/heads/pages"]
    }
  }

  bypass_actors {
    actor_id    = 5
    actor_type  = "RepositoryRole"
    bypass_mode = "always"
  }

  rules {
    creation = true
    update   = true
  }
}

# The pages pipeline: by hand, and weekly after the seed's job (Sunday
# 10:00 UTC; the seed on Hugging Face and the page that reads it move
# together); never on a push.  Its runner comes from the scaler, as gc's
# and mirror's do (../buildkite/scaler.mjs: a pages build wants one gha
# runner).
resource "buildkite_pipeline" "pages" {
  name           = "pages"
  slug           = "pages"
  description    = "Publish Fluffy in the browser to GitHub Pages (the fluffy repo's pages branch)"
  repository     = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id     = buildkite_cluster.default.id
  default_branch = "main"
  visibility     = "PUBLIC"
  allow_rebuilds = true
  # One deploy covers any queued before it.
  skip_intermediate_builds = true
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline: pages"
        command: "buildkite-agent pipeline upload .buildkite/pages.yml"
        agents:
          queue: "gha"
  EOT
  )
  provider_settings = {
    trigger_mode          = "none"
    build_branches        = false
    build_pull_requests   = false
    build_tags            = false
    publish_commit_status = false
  }
}

resource "buildkite_pipeline_schedule" "pages_weekly" {
  pipeline_id = buildkite_pipeline.pages.id
  label       = "Weekly"
  cronline    = "37 11 * * 0"
  branch      = "main"
  commit      = "HEAD"
  enabled     = true
}

# The organization's own site (the user, 2026-12-15: "Can I have an org
# webpage at libfluffy.so"; the demo "try.libfluffy.so"): the repository
# fluffy-linux.github.io, its Pages from main, at the domain libfluffy.so.
# Made empty: its first commit, like every commit of ours, is signed with
# the project's key (the user: "the initial commit won't be signed", of
# GitHub's auto_init), pushed to main; Pages is turned on, with its
# domain, once that commit is there (GitHub turns Pages on only for a
# branch that exists).  The demo keeps its own
# subdomain: fluffy's Pages block (github.tf, once the first deploy has
# made the branch pages) gets cname try.libfluffy.so.  DNS (the user's, at
# the registrar): libfluffy.so's A and AAAA records at GitHub Pages'
# addresses, www and try CNAMEs to fluffy-linux.github.io; the domain
# verified in the organization's Pages settings (no provider resource).
# HTTPS is enforced once GitHub has its certificate (https_enforced, a
# later apply: GitHub refuses it before).
resource "github_repository" "site" {
  name         = "fluffy-linux.github.io"
  description  = "libfluffy.so: Fluffy Linux's home"
  homepage_url = "https://libfluffy.so"
  visibility   = "public"

  has_issues    = false
  has_projects  = false
  has_wiki      = false
  has_downloads = false

  archive_on_destroy = true

  lifecycle {
    prevent_destroy = true
  }
}
