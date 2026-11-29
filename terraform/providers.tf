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
    github = {
      source  = "integrations/github"
      version = "~> 6.0"
    }
  }
}

# Buildkite, with an API token that can write pipelines and clusters
# (pass: fluffy/buildkite-terraform-token), in the environment; scripts/tf
# sets it.
provider "buildkite" {
  organization = "fluffy-linux"
}

# GitHub, with a classic token that has admin:org and repo but not
# delete_repo (pass: fluffy/github-terraform-token), in the environment;
# scripts/tf sets it.
provider "github" {
  owner = "fluffy-linux"
}
