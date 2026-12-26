# Buildkite: the cluster, its self-hosted queues and the pipelines.  Imported 2026-11-24 from what had been set up by hand.  The
# agent token isn't managed here (Terraform would keep its value in state);
# it is the fluffy repo's Actions secret, made by hand.  The cluster's hosted queues
# (linux-*, macos-*, windows-*), which came with the account, are left
# alone.

resource "buildkite_cluster" "default" {
  name                           = "Default cluster"
  hosted_container_cache_enabled = true
  hosted_git_mirror_enabled      = false
}

# The cluster's default queue, where steps that name no queue go.  Its GCP
# agents are gone (CI's steps all name gha now); the queue stays, empty,
# because it is the cluster's default.
resource "buildkite_cluster_queue" "mufasa" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "mufasa"
  description          = ""
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = true
}

# Agents on GitHub-hosted runners, one CI job each: the fluffy repo's
# workflow .github/workflows/buildkite-agent.yml starts one per waiting
# job.  Their agent token is its own, kept as that repo's Actions secret
# (not in Terraform, which would keep its value in state).
resource "buildkite_cluster_queue" "gha" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "gha"
  description          = "GitHub-hosted runners, one job each"
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = true
}

# CI's promote step alone (FLUFFY_CI_PROMOTE_QUEUE in the fluffy repo's
# .buildkite/pipeline.yml): its agents, also on GitHub-hosted runners (the
# workflow's promote-agent job), hold the world manifests' signing key and
# take one job each, so the key is never where a build runs.
resource "buildkite_cluster_queue" "gha_promote" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "gha-promote"
  description          = "GitHub-hosted runners for CI's promote steps, which sign world manifests"
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = true
}

# aarch64's half of every CI build (the fluffy repo's .buildkite/pipeline.yml,
# FLUFFY_CI_QUEUE_aarch64), on GitHub's arm64 runners (the workflow's agent
# job on ubuntu-24.04-arm): its recipe checksums are aarch64's, so it is
# built there.
resource "buildkite_cluster_queue" "gha_arm64" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "gha-arm64"
  description          = "GitHub-hosted arm64 runners, aarch64's CI jobs"
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = true
}

# aarch64's promote steps, as gha-promote is x86_64's: the signing key on
# an arm64 runner that runs nothing else.
resource "buildkite_cluster_queue" "gha_arm64_promote" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "gha-arm64-promote"
  description          = "GitHub-hosted arm64 runners for aarch64's promote steps, which sign world manifests"
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = true
}

# The mirror sync's queue (mirror/): its agents will be GitHub-hosted
# runners, like promote's, holding the mirror App's key.
resource "buildkite_cluster_queue" "mirror" {
  cluster_id           = buildkite_cluster.default.id
  key                  = "mirror"
  description          = ""
  retry_agent_affinity = "prefer-warmest"
  use_github_app_token = false
}

# CI: every push to main (and pull requests) runs the commit's build
# (.buildkite/pipeline.yml): each architecture's phases, then the join;
# and every push to wasm64, the branch that replaces arm64's worlds by
# WebAssembly's (the user, 2026-12-26: "Let's replace arm64 if we can"),
# until it is main's.
resource "buildkite_pipeline" "fluffy" {
  name                 = "fluffy"
  slug                 = "fluffy"
  description          = "Fluffy Linux"
  repository           = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id           = buildkite_cluster.default.id
  default_branch       = "main"
  branch_configuration = "main wasm64"
  visibility           = "PUBLIC"
  allow_rebuilds       = true
  # The upload runs where the pipeline's steps do (.buildkite/pipeline.yml's
  # agents: queue:), the gha queue: on the default queue it started a GCP
  # agent for a two-second job.
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline:"
        command: "buildkite-agent pipeline upload"
        agents:
          queue: "gha"
  EOT
  )
  provider_settings = {
    build_branches                                      = true
    build_check_run_completed                           = false
    build_create_event                                  = false
    build_deployment_status_created                     = false
    build_issue_comment_created                         = false
    build_issues                                        = false
    build_merge_group_checks_requested                  = false
    build_pull_request_base_branch_changed              = false
    build_pull_request_converted_to_draft               = false
    build_pull_request_dequeued                         = false
    build_pull_request_edited                           = false
    build_pull_request_forks                            = false
    build_pull_request_labels_changed                   = false
    build_pull_request_merge_commits                    = false
    build_pull_request_ready_for_review                 = false
    build_pull_request_reopened                         = false
    build_pull_request_review_comment_created           = false
    build_pull_request_review_dismissed                 = false
    build_pull_request_review_requested                 = false
    build_pull_request_review_submitted                 = false
    build_pull_request_stacks                           = false
    build_pull_requests                                 = true
    build_release_created                               = false
    build_release_published                             = false
    build_release_released                              = false
    build_tags                                          = false
    cancel_deleted_branch_builds                        = false
    cancel_when_merge_group_destroyed                   = false
    filter_enabled                                      = false
    github_workflow_access_tokens_enabled               = false
    ignore_default_branch_pull_requests                 = false
    issue_comment_command_word                          = "/bk"
    issue_comment_match_mode                            = "exact"
    prefix_pull_request_fork_branch_names               = true
    prevent_custom_statuses_from_using_buildkite_prefix = true
    publish_blocked_as_pending                          = false
    publish_commit_status                               = true
    publish_commit_status_per_step                      = false
    pull_request_branch_filter_enabled                  = false
    review_comment_command_word                         = "/bk"
    review_comment_match_mode                           = "exact"
    separate_pull_request_statuses                      = false
    skip_builds_for_closed_pull_requests                = true
    skip_builds_for_existing_commits                    = false
    skip_pull_request_builds_for_existing_commits       = true
    trigger_mode                                        = "code"
    use_merge_group_base_commit_for_git_diff_base       = false
    use_step_key_as_commit_status                       = false
  }
}

# A phase of an architecture's build of a commit, a build of its own
# (cross, native or converge: the fluffy repo's .buildkite/phase.yml), so
# that each has Buildkite's 4,000 jobs a build to itself.  Only triggers
# start it: the fluffy pipeline's build of the commit (its cross and native
# builds), and a native build's last gate (its converge build); a push
# never does, and the fluffy build alone reports the commit's status.
resource "buildkite_pipeline" "phase" {
  name                 = "fluffy-phase"
  slug                 = "fluffy-phase"
  description          = "Fluffy Linux: a phase of an architecture's build (cross, native, converge), triggered by fluffy"
  repository           = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id           = buildkite_cluster.default.id
  default_branch       = "main"
  branch_configuration = "main wasm64"
  visibility           = "PUBLIC"
  allow_rebuilds       = true
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline:"
        command: "buildkite-agent pipeline upload .buildkite/phase.yml"
        agents:
          queue: "gha"
  EOT
  )
  provider_settings = {
    build_branches                                      = false
    build_check_run_completed                           = false
    build_create_event                                  = false
    build_deployment_status_created                     = false
    build_issue_comment_created                         = false
    build_issues                                        = false
    build_merge_group_checks_requested                  = false
    build_pull_request_base_branch_changed              = false
    build_pull_request_converted_to_draft               = false
    build_pull_request_dequeued                         = false
    build_pull_request_edited                           = false
    build_pull_request_forks                            = false
    build_pull_request_labels_changed                   = false
    build_pull_request_merge_commits                    = false
    build_pull_request_ready_for_review                 = false
    build_pull_request_reopened                         = false
    build_pull_request_review_comment_created           = false
    build_pull_request_review_dismissed                 = false
    build_pull_request_review_requested                 = false
    build_pull_request_review_submitted                 = false
    build_pull_request_stacks                           = false
    build_pull_requests                                 = false
    build_release_created                               = false
    build_release_published                             = false
    build_release_released                              = false
    build_tags                                          = false
    cancel_deleted_branch_builds                        = false
    cancel_when_merge_group_destroyed                   = false
    filter_enabled                                      = false
    github_workflow_access_tokens_enabled               = false
    ignore_default_branch_pull_requests                 = false
    issue_comment_command_word                          = "/bk"
    issue_comment_match_mode                            = "exact"
    prefix_pull_request_fork_branch_names               = true
    prevent_custom_statuses_from_using_buildkite_prefix = true
    publish_blocked_as_pending                          = false
    publish_commit_status                               = false
    publish_commit_status_per_step                      = false
    pull_request_branch_filter_enabled                  = false
    review_comment_command_word                         = "/bk"
    review_comment_match_mode                           = "exact"
    separate_pull_request_statuses                      = false
    skip_builds_for_closed_pull_requests                = true
    skip_builds_for_existing_commits                    = false
    skip_pull_request_builds_for_existing_commits       = true
    trigger_mode                                        = "none"
    use_merge_group_base_commit_for_git_diff_base       = false
    use_step_key_as_commit_status                       = false
  }
}

# The nightly fork sync (mirror/pipeline.yml): only on its schedule, never
# on a push.
resource "buildkite_pipeline" "mirror" {
  name           = "mirror"
  slug           = "mirror"
  description    = "Mirror Fluffy Linux dependencies"
  repository     = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id     = buildkite_cluster.default.id
  default_branch = "main"
  visibility     = "PUBLIC"
  allow_rebuilds = true
  # A newer build skips older ones still queued (a daily schedule that
  # waited for an agent, say): one sync covers them all.  Builds already
  # running are left to finish; the pipeline's lock/unlock gate
  # (mirror/pipeline.yml in fluffy) keeps two from overlapping.
  skip_intermediate_builds = true
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline: mirror"
        command: "buildkite-agent pipeline upload mirror/pipeline.yml"
        agents:
          queue: "mirror"
  EOT
  )
  provider_settings = {
    build_branches                                      = true
    build_check_run_completed                           = false
    build_create_event                                  = false
    build_deployment_status_created                     = false
    build_issue_comment_created                         = false
    build_issues                                        = false
    build_merge_group_checks_requested                  = false
    build_pull_request_base_branch_changed              = false
    build_pull_request_converted_to_draft               = false
    build_pull_request_dequeued                         = false
    build_pull_request_edited                           = false
    build_pull_request_forks                            = false
    build_pull_request_labels_changed                   = false
    build_pull_request_merge_commits                    = false
    build_pull_request_ready_for_review                 = false
    build_pull_request_reopened                         = false
    build_pull_request_review_comment_created           = false
    build_pull_request_review_dismissed                 = false
    build_pull_request_review_requested                 = false
    build_pull_request_review_submitted                 = false
    build_pull_request_stacks                           = false
    build_pull_requests                                 = true
    build_release_created                               = false
    build_release_published                             = false
    build_release_released                              = false
    build_tags                                          = false
    cancel_deleted_branch_builds                        = false
    cancel_when_merge_group_destroyed                   = false
    filter_enabled                                      = false
    github_workflow_access_tokens_enabled               = false
    ignore_default_branch_pull_requests                 = false
    issue_comment_command_word                          = "/bk"
    issue_comment_match_mode                            = "exact"
    prefix_pull_request_fork_branch_names               = true
    prevent_custom_statuses_from_using_buildkite_prefix = true
    publish_blocked_as_pending                          = false
    publish_commit_status                               = true
    publish_commit_status_per_step                      = false
    pull_request_branch_filter_enabled                  = false
    review_comment_command_word                         = "/bk"
    review_comment_match_mode                           = "exact"
    separate_pull_request_statuses                      = false
    skip_builds_for_closed_pull_requests                = true
    skip_builds_for_existing_commits                    = false
    skip_pull_request_builds_for_existing_commits       = true
    trigger_mode                                        = "none"
    use_merge_group_base_commit_for_git_diff_base       = false
    use_step_key_as_commit_status                       = false
  }
}

resource "buildkite_pipeline_schedule" "mirror_daily" {
  pipeline_id = buildkite_pipeline.mirror.id
  label       = "Daily"
  cronline    = "@daily"
  branch      = "main"
  commit      = "HEAD"
  enabled     = true
}

# The binary cache's garbage collector (swctl gc; the fluffy repo's
# .buildkite/gc.yml): only on its schedule, never on a push.  It runs on
# the gha queue, whose jobs' GITHUB_TOKEN may delete the sw package's
# versions (the fluffy repository is an admin of the package), and does
# nothing while the fluffy pipeline has a build running.
resource "buildkite_pipeline" "gc" {
  name           = "gc"
  slug           = "gc"
  description    = "Garbage-collect Fluffy's binary cache (ghcr.io/fluffy-linux/sw)"
  repository     = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id     = buildkite_cluster.default.id
  default_branch = "main"
  visibility     = "PUBLIC"
  allow_rebuilds = true
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline: gc"
        command: "buildkite-agent pipeline upload .buildkite/gc.yml"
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

# Daily, early in the morning (UTC), when no one is pushing: a run deletes
# 3,600 versions at most, and CI makes some 20,000 a week.
resource "buildkite_pipeline_schedule" "gc" {
  pipeline_id = buildkite_pipeline.gc.id
  label       = "Daily"
  cronline    = "17 9 * * *"
  branch      = "main"
  commit      = "HEAD"
  enabled     = true
}

moved {
  from = buildkite_pipeline_schedule.gc_weekly
  to   = buildkite_pipeline_schedule.gc
}

# fluffy-half, renamed fluffy-phase: the same pipeline.
moved {
  from = buildkite_pipeline.half
  to   = buildkite_pipeline.phase
}
