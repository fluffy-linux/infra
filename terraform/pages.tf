# Fluffy in the browser on GitHub Pages (the user, 2026-12-15: the page
# on GitHub Pages, the heavy images on Hugging Face; "it could go in
# fluffy repo on an orphan Branch ... I think of infra more of 'I build
# the house you bring the furniture'"): the fluffy repository's Pages,
# served from its orphan branch pages, at https://try.libfluffy.so (the
# user, 2026-12-15; under the organization's site, libfluffy.so, below).
# Pages itself is turned on (github.tf, the fluffy repository's pages
# block) once the first deploy has made the branch: GitHub turns Pages on
# only for a branch that exists.
#
# The furniture is the fluffy repo's: its workflow .github/workflows/
# pages.yml (by hand, and weekly after the seed's job) runs ci/pages, which
# makes the site from the signed world main.unkernel (the page, Unkernel's
# kernel and its SDK, their images unpacked) and pushes it as one fresh
# commit on pages, with the workflow's own token (contents: write) and
# signed with a key of its own (the user, 2026-12-15: "use a custom GHA
# that grabs a gpg key from secrets, a new one just for page commit
# signing"; a deploy key, tried first, can't also be a signing key).  Its
# steps are plain commands, as the organization allows only a
# repository's own actions (github.tf).  The house is here: Pages, the
# signing key's secret, and the guard that keeps the workflow's token to
# pages.

# The pages workflow's signing key: a GPG key of its own, with no
# passphrase, for the deploy's commits alone (its public half on the
# user's account, so they show as verified).  Its private half is in pass
# (fluffy/pages-signing-key, which scripts/tf passes), in this state
# (GPG-encrypted, scripts/tf: the provider has no write-only secret) and
# in the fluffy repository's Actions secret, which only its workflows
# read (pull requests are off, and forks' workflows get no secrets).
variable "pages_signing_key" {
  description = "The pages workflow's GPG signing key, armored (pass fluffy/pages-signing-key)."
  type        = string
  sensitive   = true
}

resource "github_actions_secret" "pages_signing_key" {
  repository      = github_repository.own["fluffy"].name
  secret_name     = "PAGES_SIGNING_KEY"
  plaintext_value = var.pages_signing_key
}

# Only an admin updates any branch of fluffy but pages: a workflow's token
# with contents: write (the pages workflow's) may push pages alone.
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

  has_issues    = false
  has_projects  = false
  has_wiki      = false
  has_downloads = false

  archive_on_destroy = true

  lifecycle {
    prevent_destroy = true
  }
}
