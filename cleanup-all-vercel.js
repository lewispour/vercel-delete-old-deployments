#!/usr/bin/env node
// Bulk-delete old Vercel deployments, keeping each project's live production deployment.
// Usage: see README.md. Requires Node.js 18+.

const CONFIG = {
  teamId: process.env.VERCEL_TEAM_ID,
  pageSize: 100,
  aliasRequestIntervalMs: 2100,
  maxRateLimitRetries: 5,
};

const API = "https://api.vercel.com";
const TOKEN = process.env.VERCEL_TOKEN;

const execute = process.argv.includes("--execute");
const confirmation = process.argv.find(arg =>
  arg.startsWith("--confirm-team=")
)?.split("=")[1];

if (!TOKEN) {
  throw new Error(
    "Missing VERCEL_TOKEN environment variable. " +
    "Create one at https://vercel.com/account/settings/tokens"
  );
}

if (!CONFIG.teamId) {
  throw new Error(
    "Missing VERCEL_TEAM_ID environment variable. " +
    "Find it in your Vercel dashboard under Settings → General → Team ID."
  );
}

if (execute && confirmation !== CONFIG.teamId) {
  throw new Error(
    `Deletion blocked. Confirm with --confirm-team=${CONFIG.teamId}`
  );
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let lastAliasRequestAt = 0;

async function api(path, method = "GET") {
  const separator = path.includes("?") ? "&" : "?";
  const url = `${API}${path}${separator}teamId=${CONFIG.teamId}`;

  for (let attempt = 0; attempt <= CONFIG.maxRateLimitRetries; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
    });

    const body = await response.text();
    let data = {};

    try {
      data = body ? JSON.parse(body) : {};
    } catch {
      data = { raw: body };
    }

    if (response.status === 429) {
      if (attempt === CONFIG.maxRateLimitRetries) {
        throw new Error(
          `Rate limit still active after ${attempt} retries: ${JSON.stringify(data)}`
        );
      }

      let reset = Number(data?.error?.limit?.reset);
      if (!reset) {
        reset = Number(response.headers.get("x-ratelimit-reset"));
      }

      // Vercel may return the reset time in seconds or milliseconds.
      if (reset > 0 && reset < 1e12) reset *= 1000;

      const waitMs = reset > Date.now()
        ? reset - Date.now() + 1500
        : 10 * 60 * 1000;

      console.warn(
        `\nRate limited by Vercel. Waiting ${Math.ceil(waitMs / 1000)} seconds...`
      );

      await sleep(waitMs);
      continue;
    }

    if (!response.ok) {
      throw new Error(
        `${method} ${path} failed (${response.status}): ${JSON.stringify(data)}`
      );
    }

    return data;
  }

  throw new Error("API retry limit reached.");
}

function deploymentId(d) {
  return d.uid || d.id;
}

function isInProgress(d) {
  return ["BUILDING", "QUEUED", "INITIALIZING"].includes(
    String(d.readyState || d.state || "").toUpperCase()
  );
}

async function getProjects() {
  const projects = [];
  let from;

  for (let page = 0; page < 100; page++) {
    let path = `/v10/projects?limit=${CONFIG.pageSize}`;

    if (from !== undefined && from !== null) {
      path += `&from=${encodeURIComponent(from)}`;
    }

    const result = await api(path);
    const batch = result.projects || [];

    projects.push(...batch);

    const next = result.pagination?.next;

    if (!next || batch.length === 0) break;

    from = next;

    if (page === 99) {
      throw new Error("Project pagination safety limit reached.");
    }
  }

  return projects;
}

async function getDeployments(projectId) {
  const deployments = [];
  let until;

  for (let page = 0; page < 100; page++) {
    let path =
      `/v6/deployments?projectId=${encodeURIComponent(projectId)}` +
      `&limit=${CONFIG.pageSize}`;

    if (until !== undefined) {
      path += `&until=${encodeURIComponent(until)}`;
    }

    const result = await api(path);
    const batch = result.deployments || [];

    for (const d of batch) {
      if (d.projectId !== projectId) {
        throw new Error("Unexpected project in deployment results.");
      }
    }

    deployments.push(...batch);

    if (batch.length < CONFIG.pageSize) break;

    const last = batch[batch.length - 1];

    if (!last.createdAt) {
      throw new Error("Cannot safely paginate deployment history.");
    }

    until = last.createdAt;

    if (page === 99) {
      throw new Error("Deployment pagination safety limit reached.");
    }
  }

  return deployments;
}

async function getAliases(id) {
  // Stay below Vercel's 300-requests-per-10-minute alias limit.
  const elapsed = Date.now() - lastAliasRequestAt;
  const waitMs = CONFIG.aliasRequestIntervalMs - elapsed;

  if (waitMs > 0) await sleep(waitMs);

  lastAliasRequestAt = Date.now();

  const result = await api(
    `/v2/deployments/${encodeURIComponent(id)}/aliases`
  );

  return (result.aliases || [])
    .map(a => a.alias?.toLowerCase())
    .filter(Boolean);
}

async function getLatestProduction(projectId) {
  const result = await api(
    `/v6/deployments?projectId=${encodeURIComponent(projectId)}` +
    `&target=production&state=READY&limit=1`
  );

  return result.deployments?.[0] || null;
}

async function verifyCurrentProduction(projectId, expectedId) {
  const latest = await getLatestProduction(projectId);

  if (!latest || deploymentId(latest) !== expectedId) {
    throw new Error(
      "SAFETY STOP: The latest READY production deployment has changed."
    );
  }

  return latest;
}

async function processProject(project, stats) {
  console.log(`\n================================`);
  console.log(`PROJECT: ${project.name}`);
  console.log(`ID: ${project.id}`);
  console.log(`================================`);

  const deployments = await getDeployments(project.id);

  console.log(`Deployments found: ${deployments.length}`);

  const latestProduction = await getLatestProduction(project.id);

  if (!latestProduction) {
    console.log("SKIPPED: No READY production deployment found.");
    stats.skippedProjects++;
    return;
  }

  const keepId = deploymentId(latestProduction);

  if (!keepId) {
    console.log("SKIPPED: Could not identify production deployment.");
    stats.skippedProjects++;
    return;
  }

  const keepAliases = await getAliases(keepId);

  if (keepAliases.length === 0) {
    console.log(
      "SKIPPED: No assigned aliases on the latest production deployment."
    );
    stats.skippedProjects++;
    return;
  }

  console.log(`\nKEEP: ${keepId}`);
  console.log(`Live aliases: ${keepAliases.join(", ")}`);

  stats.protectedDeployments++;

  let projectDeleted = 0;
  let projectSkipped = 0;
  let projectFailed = 0;

  // Process deployments individually. In execution mode, each deletion
  // happens before the script moves on to the next deployment.
  for (const deployment of deployments) {
    const id = deploymentId(deployment);

    if (!id || id === keepId) continue;

    if (isInProgress(deployment)) {
      console.log(`SKIP IN-PROGRESS: ${id}`);
      projectSkipped++;
      continue;
    }

    try {
      if (execute) {
        // Check that the live production deployment is still the same.
        await verifyCurrentProduction(project.id, keepId);

        // Confirm the candidate still belongs to this project.
        const current = await api(
          `/v13/deployments/${encodeURIComponent(id)}`
        );

        if (
          deploymentId(current) !== id ||
          current.projectId !== project.id
        ) {
          throw new Error("Deployment identity/project check failed.");
        }
      }

      // This is the final check immediately before a possible deletion.
      const aliases = await getAliases(id);

      if (aliases.length > 0) {
        console.log(
          `SKIP HAS ALIASES: ${id} (${aliases.join(", ")})`
        );
        projectSkipped++;
        continue;
      }

      if (!execute) {
        console.log(
          `WOULD DELETE: ${id} | ${deployment.target || "unknown"} | ` +
          `${deployment.readyState || deployment.state || "unknown"} | ` +
          `${deployment.url || ""}`
        );
        stats.candidates++;
        continue;
      }

      // Final production check immediately before deleting.
      await verifyCurrentProduction(project.id, keepId);

      await api(
        `/v13/deployments/${encodeURIComponent(id)}`,
        "DELETE"
      );

      console.log(`DELETED: ${id}`);

      projectDeleted++;
      stats.deleted++;

    } catch (error) {
      if (error.message.includes("SAFETY STOP")) {
        throw error;
      }

      console.error(`FAILED: ${id} — ${error.message}`);
      projectFailed++;
      stats.failed++;
    }
  }

  console.log(`\nFinished project: ${project.name}`);
  console.log(`Deleted: ${projectDeleted}`);
  console.log(`Skipped: ${projectSkipped}`);
  console.log(`Failed: ${projectFailed}`);

  stats.skippedDeployments += projectSkipped;
}

async function main() {
  console.log(
    execute
      ? "\n*** DELETION MODE — PROJECT-BY-PROJECT ***"
      : "\nDRY RUN — no deployments will be deleted."
  );

  console.log("\nLoading project list...");

  const projects = await getProjects();

  console.log(`Found ${projects.length} projects.\n`);

  const stats = {
    protectedDeployments: 0,
    skippedProjects: 0,
    skippedDeployments: 0,
    candidates: 0,
    deleted: 0,
    failed: 0,
  };

  for (let i = 0; i < projects.length; i++) {
    const project = projects[i];

    console.log(`\nPROJECT ${i + 1} OF ${projects.length}`);

    try {
      await processProject(project, stats);
    } catch (error) {
      console.error(
        `\nPROJECT ERROR (${project.name}): ${error.message}`
      );

      if (error.message.includes("SAFETY STOP")) {
        console.error("Aborting the entire cleanup for safety.");
        throw error;
      }

      stats.skippedProjects++;
    }
  }

  console.log("\n================================");
  console.log("CLEANUP SUMMARY");
  console.log("================================");
  console.log(`Projects found: ${projects.length}`);
  console.log(`Projects skipped: ${stats.skippedProjects}`);
  console.log(`Protected production deployments: ${stats.protectedDeployments}`);
  console.log(`Deployments skipped: ${stats.skippedDeployments}`);

  if (execute) {
    console.log(`Deleted: ${stats.deleted}`);
    console.log(`Failed: ${stats.failed}`);
  } else {
    console.log(`Potential deletion candidates: ${stats.candidates}`);
    console.log("\nDRY RUN COMPLETE. Nothing was deleted.");
    console.log(
      `Review the output before running with --execute --confirm-team=${CONFIG.teamId}`
    );
  }
}

main().catch(error => {
  console.error("\nCLEANUP ABORTED:", error.message);
  process.exitCode = 1;
});

