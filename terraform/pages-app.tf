# The fluffy-pages GitHub App: it keeps the light repository's pages
# branch in step with fluffy's (scripts/pages-sync).  The App itself is
# made by hand (GitHub has no API for creating one): repository
# permissions Contents read and write, Metadata read, no webhook,
# installable only on this account.  Its private key is in the local
# password store (fluffy/pages-app-key), never here.
#
# Its installation has exactly the light repository.  GitHub can't leave
# an installation with no repositories, so it is made by hand with light,
# its id put in pages-app.auto.tfvars.json, and this holds it there.
# Until then, nothing here exists.  As with the mirror App, no App may
# change another App's installation, so this is managed with a user's
# token: the github.user provider.

variable "pages_app_installation_id" {
  description = "The fluffy-pages App's installation on fluffy-linux (the number in its settings URL); null until the App exists."
  type        = string
  default     = null
  validation {
    condition     = var.pages_app_installation_id == null || can(regex("^[0-9]+$", var.pages_app_installation_id))
    error_message = "An installation id is a number."
  }
}

resource "github_app_installation_repositories" "pages" {
  provider              = github.user
  count                 = var.pages_app_installation_id == null ? 0 : 1
  installation_id       = var.pages_app_installation_id
  selected_repositories = [github_repository.own["light"].name]
}
