# The mirror sync's GitHub App (the fluffy repo's mirror/ and
# ci/mirror-token): which repositories its installation has.  The App
# itself is made by hand (GitHub has no API for creating one): repository
# permissions Contents and Workflows read and write, Metadata read, no
# webhook, installable only on this account.  Its private key is the
# fluffy repo's Actions secret MIRROR_APP_PRIVATE_KEY, never here: the
# workflow's mirror-agent job alone has it, and mints a token per job.
#
# The installation has exactly the forks, var.repos: a fork added to
# repos.auto.tfvars.json joins it at the same apply, and fluffy, infra
# and infra-state are never in it (the sync lists the installation's
# repositories, so they are never synced either).  GitHub can't leave an
# installation with no repositories, so it is made by hand with one fork,
# its id put in mirror-app.auto.tfvars.json, and this sets the rest.
# Until then, nothing here exists.
#
# The provider needs a user's token for this (the classic
# github-terraform-token is one), not an App's.

variable "mirror_app_installation_id" {
  description = "The mirror App's installation on fluffy-linux (the number in its settings URL); null until the App exists."
  type        = string
  default     = null
  validation {
    condition     = var.mirror_app_installation_id == null || can(regex("^[0-9]+$", var.mirror_app_installation_id))
    error_message = "An installation id is a number."
  }
}

resource "github_app_installation_repositories" "mirror" {
  count                 = var.mirror_app_installation_id == null ? 0 : 1
  installation_id       = var.mirror_app_installation_id
  selected_repositories = [for name, _ in var.repos : github_repository.fork[name].name]
}
