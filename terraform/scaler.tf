# The scaler (the user, 2026-12-13): GitHub-hosted runners started for
# Buildkite's waiting work by a Buildkite build on Buildkite's smallest
# hosted agent, which the builds themselves trigger as they begin and
# end (local.scaler_trigger, first in the fluffy, fluffy-phase, gc and
# mirror pipelines; the end, last in the fluffy repo's pipelines), and
# its own schedule while there is work (scaler_tick, below; GitHub ran
# the old scaler's "*/15" about twice a day).  A trigger step needs no
# agent, so a build starts its runners when there are none.  One round,
# then it exits: the rule and how it counts are ../buildkite/scaler.mjs,
# the step's whole command, run with no checkout.  A round took 2 s (2026-12-13), a few
# of Pro's 4,000 included Linux AMD64 vCPU minutes a month.

# Its own hosted queue, so that the secrets' policy can name it.
resource "buildkite_cluster_queue" "hosted_scaler" {
  cluster_id  = buildkite_cluster.default.id
  key         = "hosted-scaler"
  description = "Buildkite hosted, smallest Linux AMD64: the scaler alone"
  hosted_agents = {
    instance_shape = "LINUX_AMD64_2X4"
  }
}

# The secrets, from pass by scripts/tf, write-only (never in the state).
variable "scaler_app_key" {
  description = "The scaler GitHub App's private key (pass fluffy/scaler-app-key)."
  type        = string
  ephemeral   = true
  sensitive   = true
}

variable "scaler_buildkite_token" {
  description = "A Buildkite API token: read_builds, and read_pipelines and write_pipelines for its schedule's switch (pass fluffy/scaler-buildkite-token)."
  type        = string
  ephemeral   = true
  sensitive   = true
}

# Bumped when a secret's value changes in pass, so that it is written again.
variable "scaler_secrets_version" {
  type    = string
  default = "1"
}

# true: a round says what it would start, and starts nothing (a dry run,
# while the fluffy repo's old GitHub scaler still ran; false since hosted
# signing retired it, 2026-12-13).
variable "scaler_dry_run" {
  type    = bool
  default = false
}

locals {
  # Only the scaler's job may read them: first-party claims, which
  # Buildkite sets (the queue's and the pipeline's ids), not a job.
  scaler_secret_policy = yamlencode([{
    cluster_queue_id = buildkite_cluster_queue.hosted_scaler.uuid
    pipeline_id      = buildkite_pipeline.scaler.uuid
  }])
}

resource "buildkite_cluster_secret" "scaler_app_key" {
  cluster_id       = buildkite_cluster.default.uuid
  key              = "SCALER_APP_KEY"
  description      = "The scaler GitHub App's private key (Actions read and write, fluffy alone)"
  value_wo         = var.scaler_app_key
  value_wo_version = var.scaler_secrets_version
  policy           = local.scaler_secret_policy
}

resource "buildkite_cluster_secret" "scaler_buildkite_token" {
  cluster_id       = buildkite_cluster.default.uuid
  key              = "SCALER_BUILDKITE_TOKEN"
  description      = "A Buildkite API token for the scaler: read_builds, read_pipelines, write_pipelines (its schedule's switch)"
  value_wo         = var.scaler_buildkite_token
  value_wo_version = var.scaler_secrets_version
  policy           = local.scaler_secret_policy
}

resource "buildkite_pipeline" "scaler" {
  name           = "scaler"
  slug           = "scaler"
  description    = "Start GitHub-hosted runners for Buildkite's waiting work"
  repository     = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id     = buildkite_cluster.default.id
  default_branch = "main"
  visibility     = "PUBLIC"
  allow_rebuilds = true
  # The step: the script written out and run; Buildkite interpolates $ in
  # a command, so every $ of the script is $$.
  steps = yamlencode({
    steps = [{
      label              = "scale"
      agents             = { queue = buildkite_cluster_queue.hosted_scaler.key }
      checkout           = { skip = true }
      secrets            = ["SCALER_APP_KEY", "SCALER_BUILDKITE_TOKEN"]
      env                = { SCALER_DRY_RUN = var.scaler_dry_run ? "1" : "0" }
      timeout_in_minutes = 5
      command            = "cat > scaler.mjs <<'SCALER'\n${replace(file("${path.module}/../buildkite/scaler.mjs"), "$", "$$")}SCALER\nnode scaler.mjs"
    }]
  })
  provider_settings = {
    trigger_mode          = "none"
    build_branches        = false
    build_pull_requests   = false
    build_tags            = false
    publish_commit_status = false
  }
}

# The scaler's own schedule (the user, 2026-12-15: "It should be on a
# schedule yes but it should know how to enable and disable itself based
# on if anything is running"; "I'd rather not have always on"): every 10
# minutes while there is work, to top up the runners a phase's lull let go
# idle.  Made off; scaler.mjs switches it (on at a begin that wants
# runners, off at a tick or an end that finds no work), so terraform
# leaves its switch alone.  Its label is the one scaler.mjs looks for.
resource "buildkite_pipeline_schedule" "scaler_tick" {
  pipeline_id = buildkite_pipeline.scaler.id
  label       = "tick"
  cronline    = "*/10 * * * *"
  branch      = "main"
  commit      = "HEAD"
  env         = { SCALER_EVENT = "tick" }
  enabled     = false
  lifecycle {
    ignore_changes = [enabled]
  }
}

# A build's first step: the scaler, triggered, not waited for (async):
# Buildkite runs a trigger step itself, with no agent.
locals {
  scaler_trigger = <<-EOT
      - label: ":rocket: runners"
        trigger: "scaler"
        async: true
        build:
          env:
            SCALER_EVENT: "begin"
  EOT
}
