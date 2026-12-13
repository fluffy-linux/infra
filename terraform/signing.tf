# World manifests are signed on a Buildkite hosted agent (the user,
# 2026-12-13: "Buildkite Hosted signing is fine, as long as we stay
# comfortably within the limits"): the fluffy repo's CI publishes a world
# in three steps (ci/pipeline.py's publishing), and only the middle one,
# sign, has the key, on this queue, with no checkout (it carries
# ci/sign-world, openssl alone).  So the key is on no GitHub runner, where
# builds run every package's own code, and no runner is kept for it.  A
# signature took seconds: a few of Pro's 4,000 included Linux AMD64 vCPU
# minutes a month.

resource "buildkite_cluster_queue" "hosted_sign" {
  cluster_id  = buildkite_cluster.default.id
  key         = "hosted-sign"
  description = "Buildkite hosted, smallest Linux AMD64: CI's sign step alone"
  hosted_agents = {
    instance_shape = "LINUX_AMD64_2X4"
  }
}

# The signify secret key (pass fluffy/signify-world-secret: made without a
# passphrase), write-only: never in the state.
variable "world_signing_key" {
  description = "The world manifests' signify secret key (pass fluffy/signify-world-secret)."
  type        = string
  ephemeral   = true
  sensitive   = true
}

# Bumped when the key changes in pass, so that it is written again.
variable "world_signing_key_version" {
  type    = string
  default = "1"
}

# Only the sign step may read it: a job on this queue, of the fluffy-phase
# pipeline, whose builds publish the worlds.  First-party claims, which
# Buildkite sets, not a job.  (Any job can still upload a step for this
# queue, as any could for gha-promote before: Buildkite's signed
# pipelines would close that; not done.)
resource "buildkite_cluster_secret" "world_signing_key" {
  cluster_id       = buildkite_cluster.default.uuid
  key              = "WORLD_SIGNING_KEY"
  description      = "The world manifests' signify secret key, for CI's sign step"
  value_wo         = var.world_signing_key
  value_wo_version = var.world_signing_key_version
  policy = yamlencode([{
    cluster_queue_id = buildkite_cluster_queue.hosted_sign.uuid
    pipeline_id      = buildkite_pipeline.phase.uuid
  }])
}
