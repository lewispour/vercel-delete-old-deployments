# Vercel Delete Old Deployments

**Bulk-delete old Vercel deployments across every project in a team, while keeping each project's live production deployment.** Use it to cut your Vercel **Deployment Storage** bill.

A zero-dependency Node.js script. It runs as a dry run by default, so nothing is deleted until you confirm.

## Why this exists

In October 2026 Vercel [started billing existing Pro teams for Deployment Storage](https://vercel.com/changelog/deployment-storage-pricing-expands-to-existing-teams):

- Deployment Storage and Functions Storage are billed at **$0.10 per GB-month**.
- The default deployment retention window changed to **30 days**.

Every preview and old production build you keep adds to that storage. Teams with many projects can have thousands of stale deployments, and deleting them one at a time in the dashboard isn't practical. This script deletes them in bulk, safely.

## What it does

For **every project** in your Vercel team:

1. Finds the latest `READY` **production** deployment and **keeps** it.
2. Lists every other deployment (preview and old production).
3. **Skips** any deployment that is still building, queued or initializing.
4. **Skips** any deployment that still has an alias or domain assigned.
5. Deletes the rest (only when you pass `--execute`).

### Safety checks

- **Dry run by default.** Without `--execute` it only prints `WOULD DELETE` lines.
- **Team confirmation.** `--execute` only works if `--confirm-team` matches your `VERCEL_TEAM_ID`.
- **Production re-check.** Before each deletion it checks that the live production deployment hasn't changed. If it has (for example, someone deployed mid-run), the whole run stops.
- **Project ownership check.** It confirms each deployment belongs to the project being cleaned.
- **Rate limits.** It paces alias requests and waits automatically when Vercel returns `429`.
- Projects with no `READY` production deployment, or whose production deployment has no aliases, are skipped entirely.

> ⚠️ **Deleted deployments cannot be restored, and you can't roll back to them.** Always review the dry run first.

## Requirements

- Node.js **18 or newer** (uses the built-in `fetch`)
- A Vercel access token
- Your Vercel Team ID

## Setup

### 1. Create a Vercel access token

Go to **[vercel.com/account/settings/tokens](https://vercel.com/account/settings/tokens)** and create a token. Set its scope to the team you want to clean up.

### 2. Find your Team ID

In the Vercel dashboard (**[vercel.com/docs/accounts#find-your-team-id](https://vercel.com/docs/accounts#find-your-team-id)**) (it starts with `team_`).

### 3. Export both as environment variables

```bash
export VERCEL_TOKEN="YOUR_VERCEL_TOKEN"
export VERCEL_TEAM_ID="YOUR_TEAM_ID"
```

Never commit your token or paste it into the script.

## Usage

### Option A: Run with npx (no install)

**Step 1: Dry run (nothing is deleted)**

```bash
npx vercel-delete-old-deployments
```

Review the output. Each deployment that would be removed is listed as `WOULD DELETE`, and a summary is printed at the end.

**Step 2: Delete**

If everything looks correct, run:

```bash
npx vercel-delete-old-deployments --execute --confirm-team=$VERCEL_TEAM_ID
```

### Option B: Clone and run with Node

```bash
git clone https://github.com/lewispour/vercel-delete-old-deployments.git
cd vercel-delete-old-deployments

node cleanup-all-vercel.js                                          # dry run
node cleanup-all-vercel.js --execute --confirm-team=$VERCEL_TEAM_ID # delete
```

### Example output

```text
DRY RUN — no deployments will be deleted.

Loading project list...
Found 12 projects.

PROJECT 1 OF 12
================================
PROJECT: my-app
ID: prj_xxxxxxxxxxxxxxxx
================================
Deployments found: 214

KEEP: dpl_xxxxxxxxxxxxxxxx
Live aliases: my-app.vercel.app, www.example.com
SKIP HAS ALIASES: dpl_xxxxxxxxxxxxxxxx (my-app-git-main.vercel.app)
WOULD DELETE: dpl_xxxxxxxxxxxxxxxx | preview | READY | my-app-abc123.vercel.app
...

================================
CLEANUP SUMMARY
================================
Projects found: 12
Projects skipped: 1
Protected production deployments: 11
Deployments skipped: 9
Potential deletion candidates: 1873

DRY RUN COMPLETE. Nothing was deleted.
```

## Tips for keeping storage costs down

- Set a shorter **[Deployment Retention Policy](https://vercel.com/docs/deployment-retention)** so old deployments are removed automatically from now on.
- Check per-project Deployment Storage on your team's **Usage** page.
- See Vercel's [deployment storage optimization guide](https://vercel.com/docs/deployment-storage/optimize).

## FAQ

**Will this delete my live site?**
No. The latest `READY` production deployment of each project is always kept, and any deployment with an alias or domain is skipped.

**Does it work on Hobby accounts?**
It works with any account that has a Team ID and a token scoped to it. The storage billing change applies to Pro teams.

**How long does it take?**
Vercel limits alias lookups to about 300 per 10 minutes, so the script checks roughly one deployment every 2 seconds. Large teams can take a while. Leave it running.

**Can I undo a deletion?**
No. Vercel doesn't allow deleted deployments to be restored.

## Disclaimer

This is an unofficial community tool and isn't affiliated with or endorsed by Vercel. Use it at your own risk.

## License

[MIT](LICENSE)
