# Fluffy in the browser on GitHub Pages (the user, 2026-12-15: the page
# on GitHub Pages, the heavy images on Hugging Face; "it could go in
# fluffy repo on an orphan Branch ... I think of infra more of 'I build
# the house you bring the furniture'"; 2026-12-16: "Pages Branch deploys
# pages, main branch deploys build kite"): the fluffy repository's Pages,
# served from its branch pages, at https://try.libfluffy.so (github.tf's
# pages block).  The furniture is that branch: the loader's own source
# (index.html, sw.js, data-worker.js, CNAME, .nojekyll), committed there
# and signed like any change, which GitHub Pages deploys on push; nothing
# on main builds or deploys it.  The house is here: Pages and its domain,
# the guard below, and the organization's site.  (Until 2026-12-16 a
# workflow made the site from a world and pushed it with a signing key of
# its own, PAGES_SIGNING_KEY: deleted with it.)

# Only an admin updates any branch of fluffy but pages: anything else that
# may write the repository's contents (a workflow's token with contents:
# write) may push pages alone.
# Nothing else pushes fluffy's branches (CI pushes none: images and
# worlds go to the registry); the user, and anything pushing as the user,
# is an admin (role 5, as own_branches_history: an App sees
# OrganizationAdmin's id as null).
resource "github_repository_ruleset" "fluffy_pages_only" {
  repository  = github_repository.own["fluffy"].name
  name        = "branches but pages: updated by admins only"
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

# The organization's own site (the user, 2026-12-15: "Can I have an org
# webpage at libfluffy.so"; the demo "try.libfluffy.so"): the repository
# fluffy-linux.github.io, its Pages from main, at the domain libfluffy.so.
# Made empty: its first commit, like every commit of ours, is signed with
# the project's key (the user: "the initial commit won't be signed", of
# GitHub's auto_init), pushed to main; Pages is turned on, with its
# domain, once that commit is there (GitHub turns Pages on only for a
# branch that exists).  The demo keeps its own subdomain: fluffy's Pages
# block (github.tf, once the first deploy has made the branch pages) gets
# cname try.libfluffy.so.  DNS (the user's, at the registrar):
# libfluffy.so's A and AAAA records at GitHub Pages' addresses, www and
# try CNAMEs to fluffy-linux.github.io; the domain verified in the
# organization's Pages settings (no provider resource).  HTTPS is
# enforced once GitHub has its certificate (https_enforced, a later
# apply: GitHub refuses it before).
resource "github_repository" "site" {
  name         = "fluffy-linux.github.io"
  description  = "libfluffy.so: Fluffy Linux's home"
  homepage_url = "https://libfluffy.so"
  visibility   = "public"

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
