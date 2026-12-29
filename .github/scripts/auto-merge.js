#!/usr/bin/env node
"use strict";

const { spawnSync } = require("child_process");
const { checkPolicyCompliance, checkUserStarred, containsToolVaneBacklink } = require("./issue-to-pr.js");

const REPO_OWNER = "raihaninfo";
const REPO_NAME = "toolvane";
const ALLOWED_DATA_FILE_RE = /^data\/(tools\/[a-z0-9-]+\.json|verified-badges\.json)$/;
const TOOL_FILE_RE = /^data\/tools\/[a-z0-9-]+\.json$/;

function isAllowedDataFile(filePath) {
  return ALLOWED_DATA_FILE_RE.test(String(filePath || "").replace(/\\/g, "/"));
}

function allFilesAllowed(files) {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => isAllowedDataFile(typeof f === "string" ? f : f && f.path));
}

function checksAllPassed(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return false;
  return rollup.every((item) => {
    if (!item) return false;
    if (item.__typename === "CheckRun" || item.status !== undefined) {
      return item.status === "COMPLETED" && ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(item.conclusion);
    }
    if (item.__typename === "StatusContext" || item.state !== undefined) {
      return item.state === "SUCCESS";
    }
    return false;
  });
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function hasLabel(pr, labelName) {
  return Array.isArray(pr.labels) && pr.labels.some((l) => (l.name || "").toLowerCase() === labelName.toLowerCase());
}

function tryMergePR(pr) {
  const num = pr.number;
  if (pr.isDraft) {
    console.log(`Skip #${num}: PR is a draft.`);
    return "skipped";
  }
  if (pr.mergeable !== "MERGEABLE") {
    console.log(`Skip #${num}: mergeable=${pr.mergeable}.`);
    return "skipped";
  }
  if (!allFilesAllowed(pr.files)) {
    const names = (pr.files || []).map((f) => f.path).join(", ");
    console.log(`Skip #${num}: touches non-data file(s): ${names}`);
    return "skipped";
  }
  if (!checksAllPassed(pr.statusCheckRollup)) {
    console.log(`Skip #${num}: CI checks have not all passed.`);
    return "skipped";
  }

  const args = ["pr", "merge", String(num), "--squash"];
  if (!pr.isCrossRepository) {
    args.push("--delete-branch");
  }
  let res = run("gh", args);
  if (res.status !== 0 && args.includes("--delete-branch")) {
    // Fallback if branch deletion fails (e.g., already deleted or protected).
    res = run("gh", ["pr", "merge", String(num), "--squash"]);
  }
  if (res.status !== 0) {
    console.error(`Failed to merge #${num}: ${(res.stderr || res.stdout).trim()}`);
    return "failed";
  }
  console.log(`Merged PR #${num} (${pr.title}).`);
  return "merged";
}

function cleanupBranches() {
  const repo = process.env.GITHUB_REPOSITORY || "raihaninfo/toolvane";
  const openRes = run("gh", [
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "200",
    "--json",
    "headRefName",
  ]);
  if (openRes.status !== 0) {
    throw new Error(`Failed to list open PRs: ${openRes.stderr.trim()}`);
  }
  const openHeads = new Set(JSON.parse(openRes.stdout || "[]").map((p) => p.headRefName));

  const refsRes = run("gh", [
    "api",
    "--paginate",
    `repos/${repo}/git/matching-refs/heads/tool/`,
    "--jq",
    ".[].ref",
  ]);
  if (refsRes.status !== 0) {
    throw new Error(`Failed to list tool/* refs: ${refsRes.stderr.trim()}`);
  }
  const refs = refsRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let deleted = 0;
  let kept = 0;
  for (const ref of refs) {
    const branch = ref.replace(/^refs\/heads\//, "");
    if (!branch.startsWith("tool/")) continue;
    if (openHeads.has(branch)) {
      kept++;
      continue;
    }
    const delRes = run("gh", ["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`]);
    if (delRes.status === 0) {
      deleted++;
      console.log(`Deleted stale branch: ${branch}`);
    } else {
      console.warn(`Could not delete ${branch}: ${delRes.stderr.trim()}`);
    }
  }
  console.log(`Branch cleanup complete: deleted=${deleted}, kept_open_pr=${kept}`);
}

function ensureLabel(name, color, description) {
  const res = run("gh", ["label", "create", name, "--color", color, "--description", description, "--force"]);
  if (res.status !== 0) {
    console.warn(`Could not ensure label ${name}: ${res.stderr.trim()}`);
  }
}

function extractSubmitter(pr) {
  const authorLogin = (pr && pr.author && pr.author.login) || "";
  if (/^(github-actions\[bot\]|app\/github-actions)$/i.test(authorLogin)) {
    const match = String((pr && pr.body) || "").match(/submitted by @([a-zA-Z0-9-]+)/i);
    return match ? match[1] : "";
  }
  return authorLogin;
}

async function checkToolBadge(slug, url, repoUrl) {
  if (url) {
    try {
      const res = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
        headers: {
          "User-Agent": "ToolVane-BadgeVerifier/1.0 (+https://vane.toolsaid.com)",
          Accept: "text/html,application/xhtml+xml,*/*",
        },
      });
      if (res.ok) {
        const html = await res.text();
        if (containsToolVaneBacklink(html, slug)) {
          return { verified: true, source: "website" };
        }
      }
    } catch (err) {
      console.warn(`Website badge check skipped for ${slug}: ${err.message}`);
    }
  }
  const ghMatch = String(repoUrl || "")
    .trim()
    .match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git|\/)?$/i);
  if (ghMatch) {
    const [, owner, repo] = ghMatch;
    try {
      const headers = {
        Accept: "application/vnd.github+json",
        "User-Agent": "ToolVane-BadgeVerifier/1.0",
      };
      if (process.env.GH_TOKEN) {
        headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
      }
      const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/readme`, {
        signal: AbortSignal.timeout(10000),
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (data.content) {
          const decoded = Buffer.from(data.content, "base64").toString("utf8");
          if (containsToolVaneBacklink(decoded, slug)) {
            return { verified: true, source: "github-readme" };
          }
        }
      }
    } catch (err) {
      console.warn(`README badge check skipped for ${slug}: ${err.message}`);
    }
  }
  return { verified: false, source: "" };
}

function commentContains(pr, marker) {
  return Array.isArray(pr.comments) && pr.comments.some((c) => c && typeof c.body === "string" && c.body.includes(marker));
}

function postPRComment(prNum, body) {
  const res = spawnSync("gh", ["pr", "comment", String(prNum), "--body-file", "-"], {
    encoding: "utf8",
    input: body,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    console.warn(`Failed to comment on PR #${prNum}: ${(res.stderr || "").trim()}`);
  }
}

async function triageOpenPRs() {
  ensureLabel("out-of-scope", "B60205", "Outside ToolVane editorial policy scope");
  ensureLabel("verified-badge", "0E8A16", "ToolVane badge verified on website or README (dofollow)");
  ensureLabel("starred", "FBCA04", "Submitter starred the ToolVane repository");
  ensureLabel("fast-track", "5319E7", "Starred + Verified badge — priority 24h review");
  ensureLabel("standard-queue", "C5DEF5", "Standard review queue (nofollow until badge verified)");

  const listRes = run("gh", [
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title,body,author,labels,files,headRefOid,headRepository,headRepositoryOwner,comments",
  ]);
  if (listRes.status !== 0) {
    throw new Error(`Failed to list open PRs: ${listRes.stderr.trim()}`);
  }
  const prs = JSON.parse(listRes.stdout || "[]");
  let triaged = 0;
  let fastTracked = 0;
  let rejected = 0;
  let skipped = 0;

  for (const pr of prs) {
    const toolFile = (pr.files || []).find((f) => TOOL_FILE_RE.test(String((f && f.path) || "")));
    if (!toolFile) {
      skipped++;
      continue;
    }
    const owner = pr.headRepositoryOwner && pr.headRepositoryOwner.login;
    const repo = pr.headRepository && pr.headRepository.name;
    const ref = pr.headRefOid;
    if (!owner || !repo || !ref) {
      console.log(`Skip #${pr.number}: missing head repository metadata.`);
      skipped++;
      continue;
    }

    const fileRes = run("gh", [
      "api",
      `repos/${owner}/${repo}/contents/${toolFile.path}?ref=${ref}`,
      "--jq",
      ".content",
    ]);
    if (fileRes.status !== 0 || !fileRes.stdout.trim()) {
      console.log(`Skip #${pr.number}: could not fetch ${toolFile.path}.`);
      skipped++;
      continue;
    }

    let tool;
    try {
      const jsonStr = Buffer.from(fileRes.stdout.replace(/\s+/g, ""), "base64").toString("utf8");
      tool = JSON.parse(jsonStr);
    } catch (err) {
      console.log(`Skip #${pr.number}: invalid JSON in ${toolFile.path} (${err.message}).`);
      skipped++;
      continue;
    }

    const policy = checkPolicyCompliance({ name: tool.name, url: tool.url, payload: tool });
    if (!policy.allowed) {
      run("gh", ["pr", "edit", String(pr.number), "--add-label", "out-of-scope"]);
      if (!commentContains(pr, "editorial guidelines")) {
        postPRComment(
          pr.number,
          `Thanks for your submission! However, we could not accept this listing under ToolVane's editorial guidelines (https://vane.toolsaid.com/terms/):\n\n> ${policy.reason}\n\nToolVane focuses on developer tools, AI, DevOps, design, productivity, analytics/SEO, education, and local privacy utilities.`
        );
      }
      rejected++;
      console.log(`Flagged #${pr.number} as out-of-scope: ${policy.reason}`);
      continue;
    }

    const submitter = extractSubmitter(pr);
    const [starred, badge] = await Promise.all([
      checkUserStarred(submitter),
      checkToolBadge(tool.slug, tool.url, tool.repo_url),
    ]);
    const isFastTrack = starred && badge.verified;
    const labels = [];
    if (badge.verified) labels.push("verified-badge");
    if (starred) labels.push("starred");
    if (isFastTrack) {
      labels.push("fast-track");
      fastTracked++;
    } else if (!badge.verified && !starred) {
      labels.push("standard-queue");
    }

    if (labels.length > 0) {
      run("gh", ["pr", "edit", String(pr.number), "--add-label", labels.join(",")]);
    }

    if (!isFastTrack && !commentContains(pr, "Want Fast-Track (~24h)")) {
      const starRow = starred
        ? "✅ Starred"
        : `⬜ Not starred yet ([Star ${REPO_OWNER}/${REPO_NAME}](https://github.com/${REPO_OWNER}/${REPO_NAME}))`;
      const badgeRow = badge.verified
        ? `✅ Verified via \`${badge.source}\` (**dofollow** unlocked)`
        : "⬜ Not detected (defaults to `nofollow`)";
      const queueRow = isFastTrack ? "🚀 Fast-Track (~24h)" : "Standard Queue (7–14 days)";
      const body = [
        `Thanks for submitting **${tool.name}**! Here is your current review status:`,
        "",
        "| Check | Status |",
        "| :--- | :--- |",
        `| GitHub Star | ${starRow} |`,
        `| ToolVane Badge (\`dofollow\`) | ${badgeRow} |`,
        `| Review Queue | ${queueRow} |`,
        "",
        "### Want Fast-Track (~24h) + a `dofollow` backlink?",
        `1. ⭐ Star [${REPO_OWNER}/${REPO_NAME}](https://github.com/${REPO_OWNER}/${REPO_NAME}) on GitHub.`,
        "2. Embed the [ToolVane badge](https://vane.toolsaid.com/badges/) on your website or GitHub README (unverified listings default to `nofollow`).",
        "",
        "```markdown",
        `[![Featured on ToolVane](https://vane.toolsaid.com/static/badge.svg)](https://vane.toolsaid.com/tool/${tool.slug}/)`,
        "```",
      ].join("\n");
      postPRComment(pr.number, body);
    }

    triaged++;
    console.log(`Triaged #${pr.number} (${tool.slug}): labels=[${labels.join(", ")}] submitter=${submitter || "unknown"}`);
  }

  console.log(`Triage summary: triaged=${triaged}, fast_track=${fastTracked}, out_of_scope=${rejected}, skipped=${skipped}`);
}

async function main() {
  const mode = (process.env.MERGE_MODE || "approved").trim();
  const singlePR = (process.env.EVENT_PR_NUMBER || "").trim();

  if (mode === "cleanup-branches") {
    cleanupBranches();
    return;
  }
  if (mode === "triage-open") {
    await triageOpenPRs();
    return;
  }

  let prs = [];
  if (singlePR) {
    const res = run("gh", [
      "pr",
      "view",
      singlePR,
      "--json",
      "number,title,isDraft,mergeable,isCrossRepository,headRefName,author,labels,files,statusCheckRollup",
    ]);
    if (res.status !== 0) {
      throw new Error(`Failed to view PR #${singlePR}: ${res.stderr.trim()}`);
    }
    const pr = JSON.parse(res.stdout);
    if (pr.isCrossRepository) {
      console.log(`Skipping cross-repository PR #${singlePR} in labeled event; use workflow_dispatch approved mode.`);
      return;
    }
    if (!hasLabel(pr, "approved")) {
      console.log(`Skipping PR #${singlePR}: missing approved label.`);
      return;
    }
    prs = [pr];
  } else {
    const res = run("gh", [
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "number,title,isDraft,mergeable,isCrossRepository,headRefName,author,labels,files,statusCheckRollup",
    ]);
    if (res.status !== 0) {
      throw new Error(`Failed to list open PRs: ${res.stderr.trim()}`);
    }
    const all = JSON.parse(res.stdout || "[]");
    if (mode === "fast-track-verified") {
      prs = all.filter(
        (pr) =>
          !pr.isCrossRepository &&
          (pr.headRefName || "").startsWith("tool/") &&
          pr.author &&
          /^(github-actions\[bot\]|app\/github-actions)$/i.test(pr.author.login || "") &&
          hasLabel(pr, "fast-track") &&
          hasLabel(pr, "verified-badge")
      );
    } else {
      prs = all.filter((pr) => hasLabel(pr, "approved"));
    }
  }

  if (prs.length === 0) {
    console.log(`No matching PRs found for mode "${mode}".`);
    return;
  }

  let merged = 0;
  let skipped = 0;
  let failed = 0;
  for (const pr of prs) {
    const outcome = tryMergePR(pr);
    if (outcome === "merged") merged++;
    else if (outcome === "skipped") skipped++;
    else failed++;
  }
  console.log(`Auto-merge summary (${mode}): merged=${merged}, skipped=${skipped}, failed=${failed}`);
  if (failed > 0 && singlePR) {
    process.exit(1);
  }
}

module.exports = { isAllowedDataFile, allFilesAllowed, checksAllPassed, extractSubmitter };

if (require.main === module) {
  Promise.resolve(main()).catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
