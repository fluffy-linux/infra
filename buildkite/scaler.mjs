// The scaler (the user, 2026-12-13: "make the scaler more stupid"): one
// round, then exit.  It runs as the scaler pipeline's one step
// (terraform/scaler.tf) on Buildkite's smallest hosted agent, with no
// checkout (this file is the step's command), when a build asks: the
// fluffy, fluffy-phase, gc and mirror pipelines trigger it as they begin
// (SCALER_EVENT=begin) and as they end (end), with no schedule.
//
// The rule, from the builds Buildkite has scheduled or running (or
// failing: running still, with a job failed):
//   a build of fluffy or fluffy-phase on main   gha 10, gha-arm64 10
//   else a gc build                             gha 4
//   else a mirror build                         mirror 4
//   else                                        nothing
// For each queue it starts as many agent runs of the fluffy repo's
// .github/workflows/buildkite-agent.yml as it wants beyond those queued
// or in progress (a run's name is "agent <queue>"; one still queued after
// STALE seconds doesn't count: GitHub can leave a run queued for good).
// As a build ends, the build that triggered it (BUILDKITE_TRIGGERED_FROM_
// BUILD_ID) no longer counts, and the runs still queued beyond what is
// wanted are cancelled; an agent already running leaves when idle
// (ci/gha-agent.sh).  GitHub's Free plan runs 20 jobs at once, and the
// rule never asks for more.
//
// Environment: SCALER_BUILDKITE_TOKEN (a Buildkite API token, read_builds
// alone), SCALER_APP_KEY (the scaler GitHub App's private key: Actions read
// and write, on fluffy alone; each round mints a token of fluffy and
// actions alone, and revokes it), both Buildkite secrets; SCALER_EVENT,
// begin or end (the trigger's); BUILDKITE_TRIGGERED_FROM_BUILD_ID;
// SCALER_DRY_RUN=1: say what it would start or cancel, do nothing.
// Nothing secret is printed.
import { createSign } from "node:crypto";

const ORG = "fluffy-linux";
const REPO = "fluffy-linux/fluffy";
const WORKFLOW = "buildkite-agent.yml";
const APP_CLIENT_ID = "Iv23liFfCwdwOZHLjyfS";
const INSTALLATION = "192425543";
const STALE = 600;
const DRY = process.env.SCALER_DRY_RUN === "1";
const EVENT = process.env.SCALER_EVENT;
if (EVENT !== "begin" && EVENT !== "end") throw new Error(`SCALER_EVENT is begin or end, not ${EVENT}`);
const FROM = process.env.BUILDKITE_TRIGGERED_FROM_BUILD_ID || "";

const need = (name) => process.env[name] || (() => { throw new Error(`${name} unset`); })();
const bk = need("SCALER_BUILDKITE_TOKEN");
const appKey = need("SCALER_APP_KEY");

async function call(url, auth, method = "GET", body) {
  const r = await fetch(url, {
    method,
    headers: {
      Authorization: auth,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${method} ${url.replace(/\?.*/, "")}: HTTP ${r.status}`);
  return r.status === 204 ? null : r.json();
}

// The builds: every scheduled, running or failing build of the
// organization (but the scaler's own, and, as a build ends, the build that
// is ending).  Failing is a running build with a job failed: mirror build
// 23 (2026-12-14), its scaler trigger failed, was failing, and its job
// still waited for a runner.
const builds = (await call(
  `https://api.buildkite.com/v2/organizations/${ORG}/builds?state[]=scheduled&state[]=running&state[]=failing&per_page=100`,
  `Bearer ${bk}`)).filter((b) => b.pipeline.slug !== "scaler" && !(EVENT === "end" && b.id === FROM));
const active = (slugs, branch) => builds.some((b) => slugs.includes(b.pipeline.slug) && (!branch || b.branch === branch));
const want = active(["fluffy", "fluffy-phase"], "main") ? { gha: 10, "gha-arm64": 10 }
  : active(["gc"]) ? { gha: 4 }
  : active(["mirror"]) ? { mirror: 4 }
  : {};
console.log(`${EVENT}; builds: ${builds.map((b) => `${b.pipeline.slug}#${b.number} ${b.branch} ${b.state}`).join(", ") || "none"}`);
if (EVENT === "begin" && Object.keys(want).length === 0) {
  console.log("nothing to start");
  process.exit(0);
}

// A token of the App's installation, fluffy and actions alone.
const b64 = (s) => Buffer.from(s).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const jwtBody = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(JSON.stringify({ iat: now - 60, exp: now + 540, iss: APP_CLIENT_ID }))}`;
const jwt = `${jwtBody}.${createSign("RSA-SHA256").update(jwtBody).sign(appKey, "base64url")}`;
const { token } = await call(`https://api.github.com/app/installations/${INSTALLATION}/access_tokens`,
  `Bearer ${jwt}`, "POST", { repositories: ["fluffy"], permissions: { actions: "write" } });
const gh = `Bearer ${token}`;
try {
  // The agent runs queued (not stale) or in progress, by queue.
  const api = `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}`;
  const runs = [];
  for (const status of ["queued", "in_progress"]) {
    const page = await call(`${api}/runs?status=${status}&event=workflow_dispatch&per_page=100`, gh);
    runs.push(...page.workflow_runs.filter((r) =>
      status === "in_progress" || now - Date.parse(r.created_at) / 1000 < STALE));
  }
  const queueOf = (r) => (r.display_title || "").replace(/^agent /, "");
  if (EVENT === "begin") {
    for (const [queue, most] of Object.entries(want)) {
      const have = runs.filter((r) => queueOf(r) === queue).length;
      const start = Math.max(0, most - have);
      for (let i = 0; i < (DRY ? 0 : start); i++) {
        await call(`${api}/dispatches`, gh, "POST", { ref: "main", inputs: { queue } });
      }
      console.log(`${queue}: want ${most}, have ${have}, ${DRY ? "would start" : "started"} ${start}`);
    }
  } else {
    // The runs still queued (no runner yet) beyond what is wanted.
    const queued = runs.filter((r) => r.status === "queued");
    for (const queue of new Set(queued.map(queueOf))) {
      const mine = queued.filter((r) => queueOf(r) === queue);
      const extra = Math.max(0, mine.length - Math.max(0, (want[queue] || 0) -
        runs.filter((r) => queueOf(r) === queue && r.status !== "queued").length));
      for (const r of mine.slice(0, DRY ? 0 : extra)) {
        await call(`https://api.github.com/repos/${REPO}/actions/runs/${r.id}/cancel`, gh, "POST");
      }
      console.log(`${queue}: want ${want[queue] || 0}, queued ${mine.length}, ${DRY ? "would cancel" : "cancelled"} ${extra}`);
    }
  }
} finally {
  await call("https://api.github.com/installation/token", gh, "DELETE");
}
