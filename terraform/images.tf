# The demo's boot disks, published weekly to Hugging Face (the user,
# 2026-12-15: "Like mirror, but just a new weekly disk to huggingface";
# "we grab the client, as part of our setup. Build a hard disk like we
# already do. Publish with their official client ... Put it on a
# buildkite cron, same scaler"): the images pipeline, whose steps are the
# fluffy repo's .buildkite/images.yml (the seed made from the signed world
# main.unkernel by ci/unkernel-seed, booted, then uploaded to the dataset
# fluffy-linux/images, huggingface.tf: the seed and its data disk's
# template first, seed.json last).  On an aarch64 runner (the boot test
# runs Fluffy's own aarch64 node); its runner comes from the scaler, as
# mirror's and gc's do (../buildkite/scaler.mjs: an images build wants one
# gha-arm64 runner).  A page loaded once stays on its seed (the page pins
# it by the dataset's commit), so a new seed each week tears no one's
# disk.

variable "hf_images_token" {
  description = "A Hugging Face token that may write the dataset fluffy-linux/images alone (pass fluffy/hf-images-token)."
  type        = string
  ephemeral   = true
  sensitive   = true
}

# Bumped when the token changes in pass, so that it is written again.
variable "hf_images_token_version" {
  type    = string
  default = "1"
}

resource "buildkite_pipeline" "images" {
  name           = "images"
  slug           = "images"
  description    = "Publish Fluffy on Unkernel's boot disk to Hugging Face (fluffy-linux/images)"
  repository     = "https://github.com/fluffy-linux/fluffy.git"
  cluster_id     = buildkite_cluster.default.id
  default_branch = "main"
  visibility     = "PUBLIC"
  allow_rebuilds = true
  # One publish covers any queued before it.
  skip_intermediate_builds = true
  steps = chomp(<<-EOT
    steps:
      ${indent(2, chomp(local.scaler_trigger))}
      - label: ":pipeline: images"
        command: "buildkite-agent pipeline upload .buildkite/images.yml"
        agents:
          queue: "gha-arm64"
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

# Weekly, Sunday 10:00 UTC (the user, 2026-12-14: "Sunday 10 UTC is
# fine"); by hand too.
resource "buildkite_pipeline_schedule" "images_weekly" {
  pipeline_id = buildkite_pipeline.images.id
  label       = "Weekly"
  cronline    = "0 10 * * 0"
  branch      = "main"
  commit      = "HEAD"
  enabled     = true
}

# Only the images pipeline's jobs on the gha-arm64 queue read it.
resource "buildkite_cluster_secret" "hf_images_token" {
  cluster_id       = buildkite_cluster.default.uuid
  key              = "HF_IMAGES_TOKEN"
  description      = "A Hugging Face token that may write fluffy-linux/images alone, for the images pipeline"
  value_wo         = var.hf_images_token
  value_wo_version = var.hf_images_token_version
  policy = yamlencode([{
    cluster_queue_id = buildkite_cluster_queue.gha_arm64.uuid
    pipeline_id      = buildkite_pipeline.images.uuid
  }])
}
