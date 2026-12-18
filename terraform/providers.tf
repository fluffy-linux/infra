terraform {
  required_version = ">= 1.6"

  # State in its own encrypted pass store (entry terraform-state),
  # encrypted with the GPG key; scripts/tf decrypts it into the runtime
  # directory (memory only) for each run and stores it back.  The path
  # comes from scripts/tf (-backend-config), never from here.
  backend "local" {}

  required_providers {
    buildkite = {
      source  = "buildkite/buildkite"
      version = "~> 1.0"
    }
    # The user's fork of integrations/github (2026-12-17: "spike a fork
    # of terraform-provider-github that batches things with graphql ...
    # to dramatically cut down the time of terraform apply"):
    # github.com/toushun/terraform-provider-github, upstream 6.13.0 with
    # prefetch (below), three fixes to the newer client's cache, and
    # github_repository's has_pull_requests (6.13.2).
    github = {
      source  = "toushun/github"
      version = "~> 6.13.2"
    }
    # The user's own provider (github.com/toushun/terraform-provider-huggingface).
    huggingface = {
      source  = "toushun/huggingface"
      version = "~> 0.1"
    }
  }
}

# Buildkite, with an API token that can write pipelines and clusters
# (pass: fluffy/buildkite-terraform-token), in the environment; scripts/tf
# sets it.
provider "buildkite" {
  organization = "fluffy-linux"
}

# GitHub, as the fluffy-infra GitHub App: an installation token in the
# environment, which scripts/tf mints (scripts/github-app-token).
provider "github" {
  owner = "fluffy-linux"
  # The organization's repositories, custom property values and rulesets
  # read in a few batched requests (REST lists and GraphQL) on first use,
  # each resource's refresh served from them until the first write: a
  # plan's ~800 requests, one at a time, become ~16.  Anything the batch
  # can't give exactly is read as before.
  prefetch = true
}

# GitHub as a user, for the one thing no App may do: change which
# repositories another App's installation has (mirror-app.tf).  A classic
# token (pass: fluffy/github-terraform-token), which scripts/tf passes as
# TF_VAR_github_user_token.
variable "github_user_token" {
  description = "A GitHub user's token, for the mirror App's installation alone."
  type        = string
  sensitive   = true
}

provider "github" {
  alias = "user"
  owner = "fluffy-linux"
  token = var.github_user_token
}

# The Hugging Face Hub, with the fluffy-linux organization's fine-grained
# token (pass: fluffy/huggingface-token) as HF_TOKEN in the environment;
# scripts/tf sets it.
provider "huggingface" {}
