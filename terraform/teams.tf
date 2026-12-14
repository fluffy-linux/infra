# A team for the pipelines that trigger one another, so that a scheduled
# build can trigger.  A schedule's build has no creator (Buildkite's
# changelog: "Schedules no longer have a user"), and a trigger step in a
# build with no creator may create the triggered build only when the two
# pipelines share a team with build access (the trigger step's docs).
# mirror's and gc's builds are scheduled, and each begins by triggering the
# scaler (scaler.tf): without this, mirror build 23 (2026-12-14) failed its
# trigger, so no runner started for its job.  fluffy and fluffy-phase are
# in it too: they trigger the scaler and each other, from builds GitHub's
# webhook creates (a creator), and are kept alike.
resource "buildkite_team" "ci" {
  name                = "ci"
  description         = "The pipelines that trigger one another (a scheduled build has no creator)"
  privacy             = "VISIBLE"
  default_team        = false
  default_member_role = "MEMBER"
}

resource "buildkite_pipeline_team" "ci" {
  for_each = {
    fluffy = buildkite_pipeline.fluffy.id
    phase  = buildkite_pipeline.phase.id
    mirror = buildkite_pipeline.mirror.id
    gc     = buildkite_pipeline.gc.id
    scaler = buildkite_pipeline.scaler.id
  }
  pipeline_id  = each.value
  team_id      = buildkite_team.ci.id
  access_level = "BUILD_AND_READ"
}
