# Guards on every repository, the same everywhere.  The organization is on
# GitHub Free, which has no organization rulesets, so each repository gets
# its own copies (public repositories have rulesets on Free).
#
# The mirror sync (fluffy's mirror/mirror) mirrors upstream's branches,
# deletions and force-pushes included, so these guards are what keeps a
# bug there, or a stolen sync token, from losing Fluffy's own work:
#
# - tags: never moved, never deleted, by anyone.  Ours (fluffy/<tag> release
#   points, recreated malformed tags, translation release tags) are pins
#   that recipes and submodules depend on; a tag upstream moves is kept as
#   ours and reported by the sync.
# - fluffy/** branches (the forks' own work): never deleted, never
#   force-pushed, by anyone (user, 2026-11-28: no bypass for now).  A
#   deliberate rewrite, such as the 2026-11-28 identity change, means
#   changing this file first.
# - fluffy's and infra's working branches, and light's pages: never
#   deleted; force-pushed only by an organization admin.
#
# Nobody bypasses the tag and fluffy/** rules, an admin included; lifting
# one is a change here, applied.

# "disabled" turns every ruleset here off without deleting it, for a
# deliberate rewrite of history (the 2026-11-29 signing pass):
#   scripts/tf apply -var rulesets_enforcement=disabled
variable "rulesets_enforcement" {
  type    = string
  default = "active"
  validation {
    condition     = contains(["active", "disabled"], var.rulesets_enforcement)
    error_message = "active or disabled."
  }
}

locals {
  every_repo = merge(
    { for name, _ in var.repos : name => github_repository.fork[name].name },
    { for name, _ in github_repository.own : name => github_repository.own[name].name },
  )
}

resource "github_repository_ruleset" "tags" {
  for_each    = local.every_repo
  repository  = each.value
  name        = "tags: never moved or deleted"
  target      = "tag"
  enforcement = var.rulesets_enforcement

  conditions {
    ref_name {
      include = ["~ALL"]
      exclude = []
    }
  }

  rules {
    update   = true
    deletion = true
  }
}

resource "github_repository_ruleset" "fluffy_branches" {
  for_each    = var.repos
  repository  = github_repository.fork[each.key].name
  name        = "fluffy/**: never deleted or force-pushed"
  target      = "branch"
  enforcement = var.rulesets_enforcement

  conditions {
    ref_name {
      include = ["refs/heads/fluffy/**"]
      exclude = []
    }
  }

  rules {
    deletion         = true
    non_fast_forward = true
  }
}

resource "github_repository_ruleset" "own_branches" {
  for_each = {
    fluffy = ["refs/heads/main", "refs/heads/master"]
    infra  = ["refs/heads/main"]
    light  = ["refs/heads/pages"]
  }
  repository  = github_repository.own[each.key].name
  name        = "working branches: never deleted, force-pushed by admins only"
  target      = "branch"
  enforcement = var.rulesets_enforcement

  conditions {
    ref_name {
      include = each.value
      exclude = []
    }
  }

  rules {
    deletion = true
  }
}

resource "github_repository_ruleset" "own_branches_history" {
  for_each = {
    fluffy = ["refs/heads/main", "refs/heads/master"]
    infra  = ["refs/heads/main"]
    light  = ["refs/heads/pages"]
  }
  repository  = github_repository.own[each.key].name
  name        = "working branches: force-pushed by admins only"
  target      = "branch"
  enforcement = var.rulesets_enforcement

  conditions {
    ref_name {
      include = each.value
      exclude = []
    }
  }

  # A repository admin may still rewrite them (fluffy's history was
  # rewritten on 2026-11-25 and 2026-11-28 to remove personal details).
  # The repository role, not OrganizationAdmin: GitHub shows an App (this
  # configuration's) an OrganizationAdmin bypass's id as null, so a plan
  # would always want to set it again.  Role 5 is admin.
  bypass_actors {
    actor_id    = 5
    actor_type  = "RepositoryRole"
    bypass_mode = "always"
  }

  rules {
    non_fast_forward = true
  }
}
