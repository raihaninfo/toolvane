#!/usr/bin/env node
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const REPO_OWNER = "raihaninfo";
const REPO_NAME = "toolvane";
const MAX_SUBMISSIONS_PER_WEEK = 2;
const RATE_LIMIT_WINDOW_DAYS = 7;

const LABEL_NAME = "tool-submission";
const OUT_OF_SCOPE_LABEL = "out-of-scope";
const NEEDS_FORMAT_LABEL = "needs-format";
const FAST_TRACK_LABEL = "fast-track";
const VERIFIED_LABEL = "verified-badge";
const STARRED_LABEL = "starred";
const STANDARD_QUEUE_LABEL = "standard-queue";
const RATE_LIMITED_LABEL = "rate-limited";
const DEAD_URL_LABEL = "unreachable-url";

const REQUIRED_FORM_HEADINGS = [
  "Tool Name",
  "Slug",
  "Website URL",
  "Tagline",
  "Description",
  "Category",
  "Pricing",
  "Tags",
];
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_TOOLS_PER_HOST = 3;
const HOST_CAP_EXEMPT = new Set(["toolsaid.com", "typing.toolsaid.com"]);

const BLOCKED_HOST_SUFFIXES = [
  ".chatgpt.site",
];

// Major AI model and brand trademarks frequently squatted by unofficial third-party wrapper farms.
// Closed-source submissions matching `re` in name/slug/hostname are rejected unless hosted on an official domain.
const MODEL_SQUAT_RULES = [
  {
    brand: "Google Nano Banana / Gemini",
    re: /(?:nano[- ]?banana|banana[- ]?pro|\bgemini\b)/i,
    officialHosts: ["google.com", "deepmind.google", "ai.google.dev", "aistudio.google.com"],
  },
  {
    brand: "Alibaba Qwen / Wan",
    re: /(?:qwen\d*|happywan|\bwan[- ]?2(?:\.\d)?\b)/i,
    officialHosts: ["qwen.ai", "qwenlm.github.io", "alibaba.com", "alibabacloud.com", "aliyun.com", "modelscope.cn"],
  },
  {
    brand: "Microsoft VibeVoice",
    re: /\bvibevoice\b/i,
    officialHosts: ["microsoft.com", "github.com"],
  },
  {
    brand: "OpenAI Whisper / ChatGPT / Sora",
    re: /(?:\bwhisper(?:[- ]?web)?\b|\bchatgpt\b|\bsora[- ]?\d*\b)/i,
    officialHosts: ["openai.com", "chatgpt.com", "sora.com"],
  },
  {
    brand: "Meta SAM 3D",
    re: /\bsam[- ]?3d\b/i,
    officialHosts: ["meta.com", "ai.meta.com", "facebook.com"],
  },
  {
    brand: "ElevenLabs",
    re: /(?:eleven[- ]?ai\b|elevenlabs)/i,
    officialHosts: ["elevenlabs.io"],
  },
  {
    brand: "Fish Audio / FineShare / Speechnotes",
    re: /(?:\bfish[- ]?voices?\b|\bfine[- ]?voice\b|\bspeech[- ]?notes\b)/i,
    officialHosts: ["fish.audio", "fineshare.com", "speechnotes.co"],
  },
  {
    brand: "Anthropic Claude / Midjourney / DeepSeek / Kling / Veo / Seedance / Seedream",
    re: /(?:\bclaude\b|\bmidjourney\b|\bdeepseek\b|\bkling[- ]?ai\b|\bveo[- ]?3\b|\bseedance\b|\bseedream\b)/i,
    officialHosts: ["anthropic.com", "claude.ai", "midjourney.com", "deepseek.com", "klingai.com", "deepmind.google", "bytedance.com"],
  },
];

const DIRECTORY_BADGE_PATTERNS = [
  "twelve tools",
  "fazier",
  "startup fame",
  "turbo0",
  "mossai",
  "toolfame",
  "deeplaunch",
  "showmysites",
  "good ai tools",
  "findly.tools",
  "dang.ai",
  "saasfame",
  "toolrain",
  "aidirs",
  "showmebestai",
  "justsimple",
  "similarlabs",
  "submit ai tools",
];

const FAKE_URGENCY_PATTERNS = [
  "29:54",
  "only 32 spots left",
  "limited-time sale: get 50% off",
];

const POLICY_RULES = [
  {
    name: "Consumer crypto wallet, exchange, token, or staking/energy app",
    re: /\b(crypto\s*wallet|bitcoin\s*wallet|tron\s*wallet|solana\s*wallet|eth(?:ereum)?\s*wallet|web3\s*wallet|self[- ]custody\s+(?:wallet|tron|crypto)|trc-?20|erc-?20\s+wallet|usdt|trx\s+burn|crypto\s*exchange|token\s*swap|defi\s+yield|staking\s+pool|energy\s+rental|nft\s+marketplace|memecoin|airdrop\s+farm)\b/i,
  },
  {
    name: "Gambling, casino, or sports betting service",
    re: /\b(online\s*casino|sports\s*betting|gambling|slot\s*machine|poker\s*site|lottery\s*picks)\b/i,
  },
  {
    name: "YMYL loan, bridging finance, mortgage, or forex trading signal service",
    re: /\b(bridging\s+finance|payday\s+loan|mortgage\s+broker|property\s+finance|forex\s+signals?|binary\s+options?|credit\s+repair|debt\s+consolidation)\b/i,
  },
  {
    name: "YMYL medical diagnosis or clinical calculator app",
    re: /\b(clinical\s+calculators?|medical\s+reference\s+directory|medical\s+diagnosis|symptom\s+checker)\b/i,
  },
  {
    name: "NSFW/adult, software piracy/crack, or engagement/sponsored-post marketplace",
    re: /\b(nsfw|porn(?:ography)?|adult\s+content|cracked\s+software|software\s+crack|keygen|pirated\s+software|buy\s+(?:followers|likes|views|sponsored\s+posts)|buying\s+sponsored\s+posts)\b/i,
  },
  {
    name: "AI humanizer or AI-detector bypass wrapper",
    re: /\b(ai\s+humanizer|humanize\s+(?:ai\s+)?text|bypass\s+ai\s+detect(?:or|ion)|undetectable\s+ai)\b/i,
  },
  {
    name: "Live face-swap, deepfake, or uncensored AI model hosting",
    re: /\b(live\s+face\s*swap|deepfake|uncensored\s+(?:ai\s+)?models?|including\s+uncensored\s+ones)\b/i,
  },
  {
    name: "Astrology, horoscope, zodiac, or off-topic lifestyle/dating novelty site",
    re: /\b(zodiac\s+sign|horoscope|astrology|moon\s+calendar|dating\s+app\s+for\s+robots|pilates\s+vs\.?\s+yoga)\b/i,
  },
  {
    name: "Competing AI tool directory aggregator",
    re: /\b(directory\s+of\s+\d+\+?\s+ai\s+tools|ai\s+tools\s+directory|bilingual\s+directory\s+of\s+\d+\+?\s+ai\s+tools)\b/i,
  },
  {
    name: "Third-party prepaid or gray-market AI API reseller gateway",
    re: /\b(prepaid\s+api\s+gateway|third-party\s+(?:multi-model\s+)?api\s+gateway|ai\s+model\s+prices\s+in\s+cny)\b/i,
  },
];

function extractNormalizedHost(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function hostMatchesAny(host, allowedList) {
  return allowedList.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function countExistingToolsForHost(targetHost, excludeSlug = "") {
  if (!targetHost) return 0;
  const toolsDir = path.join("data", "tools");
  if (!fs.existsSync(toolsDir)) return 0;
  let count = 0;
  for (const file of fs.readdirSync(toolsDir)) {
    if (!file.endsWith(".json")) continue;
    const slug = file.slice(0, -5);
    if (excludeSlug && slug === excludeSlug) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(toolsDir, file), "utf8"));
      if (extractNormalizedHost(data.url) === targetHost) {
        count++;
      }
    } catch {
      // Ignore malformed files; schema validation catches them separately.
    }
  }
  return count;
}

function checkPolicyCompliance(parsed) {
  const sections = (parsed && parsed.sections) || {};
  const policySection = sections["Submission Policy Confirmation"];
  if (typeof policySection === "string" && !/\[x\]/i.test(policySection)) {
    return {
      allowed: false,
      reason: "The Submission Policy Confirmation checkbox must be checked.",
    };
  }

  const url = String((parsed && parsed.url) || "").trim();
  const payload = (parsed && parsed.payload) || {};
  const isOpenSource = Boolean(payload.open_source);
  const host = extractNormalizedHost(url);

  if (/\/blog\/.*#/i.test(url)) {
    return {
      allowed: false,
      reason: "Website URL points to a blog-post anchor rather than a standalone tool product page.",
    };
  }

  if (/\/alternatives\/[^/]+/i.test(url)) {
    return {
      allowed: false,
      reason: "Website URL points to a competitor /alternatives/ landing page rather than the product's primary homepage.",
    };
  }

  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) {
      return {
        allowed: false,
        reason: `Temporary preview domain (*${suffix}) is not accepted; please host your tool on a dedicated domain or GitHub Pages.`,
      };
    }
  }

  if (!isOpenSource && payload.pricing === "Paid" && host.endsWith(".xyz") && /\bapi\b/i.test(`${parsed && parsed.name} ${payload.slug || ""}`)) {
    return {
      allowed: false,
      reason: "Unverified paid third-party API reseller gateways on .xyz domains are not accepted.",
    };
  }

  if (!isOpenSource) {
    const brandSurface = [parsed && parsed.name, payload.slug, host].filter(Boolean).join(" ");
    for (const rule of MODEL_SQUAT_RULES) {
      const m = brandSurface.match(rule.re);
      if (m && !hostMatchesAny(host, rule.officialHosts)) {
        return {
          allowed: false,
          reason: `Unofficial third-party wrapper using major AI model/brand name (${rule.brand}; matched "${m[0]}").`,
        };
      }
    }
  }

  const haystack = [
    parsed && parsed.name,
    payload.tagline,
    payload.description,
    Array.isArray(payload.tags) ? payload.tags.join(" ") : "",
  ]
    .filter(Boolean)
    .join(" ");

  for (const rule of POLICY_RULES) {
    const match = haystack.match(rule.re);
    if (match) {
      return {
        allowed: false,
        reason: `Out of editorial scope (${rule.name}; matched "${match[0]}").`,
      };
    }
  }

  return { allowed: true, reason: "" };
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    input: opts.input,
    stdio: ["pipe", "pipe", "pipe"],
    env: opts.env || process.env,
  });
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error,
  };
}

function mustRun(cmd, args, opts = {}) {
  const res = run(cmd, args, opts);
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || (res.error && res.error.message) || "").trim();
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${res.status}): ${detail}`);
  }
  return res;
}

function parseIssueBody(body) {
  const sections = {};
  const text = String(body || "");
  const parts = text.split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const newlineIdx = part.search(/\r?\n/);
    if (newlineIdx === -1) continue;
    const heading = part.slice(0, newlineIdx).trim();
    let value = part.slice(newlineIdx).trim();
    if (value === "_No response_") value = "";
    sections[heading] = value;
  }

  const name = (sections["Tool Name"] || "").trim();
  const slug = (sections["Slug"] || "").trim().toLowerCase();
  const url = (sections["Website URL"] || "").trim();
  const tagline = (sections["Tagline"] || "").trim();
  const description = (sections["Description"] || "").trim();
  const category = (sections["Category"] || "").trim();
  const pricing = (sections["Pricing"] || "").trim();
  const openSourceRaw = (sections["Open Source"] || "false").trim().toLowerCase();
  const repoUrl = (sections["Repository URL"] || "").trim();
  const tagsRaw = (sections["Tags"] || "").trim();
  const altsRaw = (sections["Alternatives To"] || "").trim();
  const verifyRaw = (sections["Instant Badge Verification"] || "").trim().toLowerCase();
  const verifyRequested = verifyRaw.startsWith("yes");

  const tags = tagsRaw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  const alternativesTo = altsRaw
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean)
    .slice(0, 6);

  const payload = {
    name,
    slug,
    url,
    tagline,
    description,
    category,
    pricing,
    open_source: openSourceRaw === "true",
    repo_url: repoUrl,
    tags,
  };
  if (alternativesTo.length > 0) {
    payload.alternatives_to = alternativesTo;
  }
  payload.featured = false;
  payload.submitted_at = new Date().toISOString().slice(0, 10);

  return {
    sections,
    name,
    slug,
    url,
    repoUrl,
    verifyRequested,
    payload,
  };
}

function containsToolVaneBacklink(text, slug) {
  if (!text) return false;
  const lower = text.toLowerCase();
  return (
    lower.includes(`vane.toolsaid.com/tool/${slug.toLowerCase()}`) ||
    lower.includes("vane.toolsaid.com/static/badge")
  );
}

async function checkWebsite(url, slug) {
  if (!url) return false;
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
      headers: {
        "User-Agent": "ToolVane-BadgeVerifier/1.0 (+https://vane.toolsaid.com)",
        Accept: "text/html,application/xhtml+xml,*/*",
      },
    });
    if (!res.ok) return false;
    const html = await res.text();
    return containsToolVaneBacklink(html, slug);
  } catch (err) {
    console.warn(`Website backlink check skipped/failed for ${slug}: ${err.message}`);
    return false;
  }
}

async function checkGitHubReadme(repoUrl, slug) {
  const match = (repoUrl || "")
    .trim()
    .match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git|\/)?$/i);
  if (!match) return false;
  const [, owner, repo] = match;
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
    if (!res.ok) return false;
    const data = await res.json();
    if (!data.content) return false;
    const decoded = Buffer.from(data.content, "base64").toString("utf8");
    return containsToolVaneBacklink(decoded, slug);
  } catch (err) {
    console.warn(`README backlink check skipped/failed for ${slug}: ${err.message}`);
    return false;
  }
}

async function verifyBadge(slug, url, repoUrl) {
  let source = "";
  if (await checkWebsite(url, slug)) {
    source = "website";
  } else if (repoUrl && (await checkGitHubReadme(repoUrl, slug))) {
    source = "github-readme";
  }
  if (!source) {
    return { verified: false, source: "" };
  }

  const badgesPath = path.join("data", "verified-badges.json");
  let badges = {};
  if (fs.existsSync(badgesPath)) {
    badges = JSON.parse(fs.readFileSync(badgesPath, "utf8"));
  }
  badges[slug] = {
    verified: true,
    source,
    checked_at: new Date().toISOString().slice(0, 10),
  };
  const sorted = {};
  for (const k of Object.keys(badges).sort()) {
    sorted[k] = badges[k];
  }
  fs.writeFileSync(badgesPath, JSON.stringify(sorted, null, 2) + "\n", "utf8");
  return { verified: true, source };
}

function getLatestCommentBody(issueNumber) {
  const res = run("gh", [
    "issue",
    "view",
    String(issueNumber),
    "--json",
    "comments",
    "--jq",
    ".comments[-1].body // \"\"",
  ]);
  if (res.status !== 0) return "";
  return res.stdout.trim();
}

function postComment(issueNumber, bodyText, dedupeMarker) {
  if (dedupeMarker) {
    const last = getLatestCommentBody(issueNumber);
    if (last && last.includes(dedupeMarker)) {
      console.log(`Skipping duplicate comment on #${issueNumber}.`);
      return;
    }
  }
  const res = run("gh", ["issue", "comment", String(issueNumber), "--body-file", "-"], {
    input: bodyText,
  });
  if (res.status !== 0) {
    console.warn(`Failed to comment on #${issueNumber}: ${res.stderr.trim()}`);
  }
}

function getMissingFormHeadings(sections) {
  const safeSections = sections || {};
  return REQUIRED_FORM_HEADINGS.filter((heading) => {
    const val = safeSections[heading];
    return typeof val !== "string" || val.trim() === "";
  });
}

function postFormatGuide(issueNumber, missingHeadings) {
  const labelRes = run("gh", [
    "label",
    "create",
    NEEDS_FORMAT_LABEL,
    "--color",
    "FBCA04",
    "--description",
    "Submission missing required issue form fields",
    "--force",
  ]);
  if (labelRes.status !== 0) {
    console.warn(`Could not ensure label ${NEEDS_FORMAT_LABEL}: ${labelRes.stderr.trim()}`);
  }
  const editRes = run("gh", ["issue", "edit", String(issueNumber), "--add-label", NEEDS_FORMAT_LABEL]);
  if (editRes.status !== 0) {
    console.warn(`Could not add label ${NEEDS_FORMAT_LABEL} to #${issueNumber}: ${editRes.stderr.trim()}`);
  }

  const lines = [
    "Thanks for reaching out! 👋",
    "",
    "If you are submitting a new tool, our automated workflow requires the structured **Submit a Tool** form (including the submission policy confirmation).",
  ];
  if (Array.isArray(missingHeadings) && missingHeadings.length > 0) {
    lines.push("", `Missing or empty required form fields: ${missingHeadings.map((h) => `\`${h}\``).join(", ")}.`);
  }
  lines.push(
    "",
    "Please resubmit using one of these links:",
    "- **GitHub Issue Form:** https://github.com/raihaninfo/toolvane/issues/new?template=submit-tool.yml",
    "- **Interactive Web Builder:** https://vane.toolsaid.com/submit/",
    "- **Editorial Guidelines:** https://vane.toolsaid.com/terms/",
    "",
    "If this issue is a bug report or listing update rather than a new tool submission, a maintainer will follow up shortly."
  );

  postComment(issueNumber, lines.join("\n"), "template=submit-tool.yml");
}

function runFormatGuard() {
  const issueNum = Number(process.env.EVENT_ISSUE_NUMBER);
  if (!Number.isInteger(issueNum) || issueNum <= 0) {
    console.log("No valid issue number provided for format-guard.");
    return;
  }
  const parsed = parseIssueBody(process.env.EVENT_ISSUE_BODY || "");
  const missingHeadings = getMissingFormHeadings(parsed.sections);
  if (missingHeadings.length === 0) {
    console.log(`Issue #${issueNum} already includes all required form headings.`);
    return;
  }
  console.log(`Issue #${issueNum} is missing required form headings (${missingHeadings.join(", ")}). Posting format guide.`);
  postFormatGuide(issueNum, []);
}

function ensureLabel(name, color, description) {
  const res = run("gh", [
    "label",
    "create",
    name,
    "--color",
    color,
    "--description",
    description,
    "--force",
  ]);
  if (res.status !== 0) {
    console.warn(`Could not ensure label ${name}: ${res.stderr.trim()}`);
  }
}

function checkRateLimit(author, currentIssueNum) {
  if (
    !author ||
    author === "unknown" ||
    author.toLowerCase() === REPO_OWNER.toLowerCase() ||
    author.endsWith("[bot]") ||
    (process.env.EVENT_NAME || "") === "workflow_dispatch"
  ) {
    return { allowed: true, count: 0 };
  }
  const res = run("gh", [
    "issue",
    "list",
    "--author",
    author,
    "--state",
    "all",
    "--limit",
    "25",
    "--json",
    "number,title,createdAt,labels",
  ]);
  if (res.status !== 0) {
    console.warn(`Rate-limit check skipped for ${author}: ${res.stderr.trim()}`);
    return { allowed: true, count: 0 };
  }
  const cutoff = Date.now() - RATE_LIMIT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  let count = 0;
  try {
    const items = JSON.parse(res.stdout || "[]");
    for (const iss of items) {
      if (!iss || iss.number === currentIssueNum) continue;
      const created = Date.parse(iss.createdAt || "");
      if (Number.isNaN(created) || created < cutoff) continue;
      const hasSubLabel = Array.isArray(iss.labels) && iss.labels.some((l) => l.name === LABEL_NAME);
      const title = iss.title || "";
      if (hasSubLabel || title.startsWith("[Tool]:") || /^\[Submission\]/i.test(title)) {
        count++;
      }
    }
  } catch (err) {
    console.warn(`Rate-limit parse skipped for ${author}: ${err.message}`);
    return { allowed: true, count: 0 };
  }
  return { allowed: count < MAX_SUBMISSIONS_PER_WEEK, count };
}

async function checkUrlReachable(targetUrl) {
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; ToolVane-Verifier/1.0; +https://vane.toolsaid.com)",
    Accept: "text/html,application/xhtml+xml,*/*",
  };
  const isOkStatus = (code) => code < 400 || [401, 403, 405, 429].includes(code);
  try {
    const headRes = await fetch(targetUrl, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
      headers,
    });
    if (isOkStatus(headRes.status) && headRes.status !== 403 && headRes.status !== 405) {
      return { reachable: true, status: headRes.status, reason: "" };
    }
    if (headRes.status === 403 || headRes.status === 405 || headRes.status >= 400) {
      const getRes = await fetch(targetUrl, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
        headers,
      });
      if (isOkStatus(getRes.status)) {
        return { reachable: true, status: getRes.status, reason: "" };
      }
      return { reachable: false, status: getRes.status, reason: `HTTP ${getRes.status}` };
    }
  } catch (headErr) {
    try {
      const getRes = await fetch(targetUrl, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
        headers,
      });
      if (isOkStatus(getRes.status)) {
        return { reachable: true, status: getRes.status, reason: "" };
      }
      return { reachable: false, status: getRes.status, reason: `HTTP ${getRes.status}` };
    } catch (getErr) {
      return { reachable: false, status: 0, reason: getErr.message || headErr.message || "Network error" };
    }
  }
  return { reachable: false, status: 0, reason: "Unreachable" };
}

async function checkSiteQuality(targetUrl, payload) {
  if (payload && payload.open_source) {
    return { allowed: true, badgeCount: 0, fakeUrgency: false, reason: "" };
  }
  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; ToolVane-Verifier/1.0; +https://vane.toolsaid.com)",
        Accept: "text/html,application/xhtml+xml,*/*",
      },
    });
    if (!res.ok) {
      return { allowed: true, badgeCount: 0, fakeUrgency: false, reason: "" };
    }
    const html = (await res.text()).slice(0, 250000).toLowerCase();
    const matchedBadges = DIRECTORY_BADGE_PATTERNS.filter((p) => html.includes(p));
    const matchedUrgency = FAKE_URGENCY_PATTERNS.filter((p) => html.includes(p));
    const badgeCount = matchedBadges.length;
    const fakeUrgency = matchedUrgency.length > 0;
    if (badgeCount >= 6 || (badgeCount >= 3 && fakeUrgency)) {
      return {
        allowed: false,
        badgeCount,
        fakeUrgency,
        reason: `Automated quality screening flagged this site as a promotional directory-farm wrapper (${badgeCount} directory-farm badges${fakeUrgency ? " + countdown urgency banner" : ""}).`,
      };
    }
    return { allowed: true, badgeCount, fakeUrgency, reason: "" };
  } catch {
    return { allowed: true, badgeCount: 0, fakeUrgency: false, reason: "" };
  }
}

async function checkUserStarred(author) {
  if (!author || author === "unknown" || author.endsWith("[bot]")) return false;
  const target = author.toLowerCase();
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "ToolVane-Verifier/1.0",
  };
  if (process.env.GH_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  }
  for (let page = 1; page <= 10; page++) {
    try {
      const res = await fetch(
        `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/stargazers?per_page=100&page=${page}`,
        { signal: AbortSignal.timeout(10000), headers }
      );
      if (!res.ok) return false;
      const users = await res.json();
      if (!Array.isArray(users) || users.length === 0) return false;
      if (users.some((u) => u && typeof u.login === "string" && u.login.toLowerCase() === target)) {
        return true;
      }
      if (users.length < 100) return false;
    } catch (err) {
      console.warn(`Stargazer check skipped for ${author}: ${err.message}`);
      return false;
    }
  }
  return false;
}

function ensureLabelExists() {
  const res = run("gh", [
    "label",
    "create",
    LABEL_NAME,
    "--color",
    "4F46E5",
    "--description",
    "Automated tool directory submission",
    "--force",
  ]);
  if (res.status !== 0) {
    console.warn(`Could not ensure label ${LABEL_NAME}: ${res.stderr.trim()}`);
  }
}

function resolveTargetIssues() {
  const eventName = process.env.EVENT_NAME || "";
  const inputIssue = (process.env.INPUT_ISSUE || "").trim();

  if (eventName === "workflow_dispatch") {
    if (!inputIssue || inputIssue.toLowerCase() === "all") {
      const res = mustRun("gh", [
        "issue",
        "list",
        "--state",
        "open",
        "--limit",
        "100",
        "--json",
        "number,title,body,author,labels",
      ]);
      const all = JSON.parse(res.stdout || "[]");
      return all.filter((iss) => {
        const title = iss.title || "";
        const hasLabel = Array.isArray(iss.labels) && iss.labels.some((l) => l.name === LABEL_NAME);
        return title.startsWith("[Tool]:") || hasLabel;
      });
    }
    if (!/^\d+$/.test(inputIssue)) {
      throw new Error(`Invalid issue_number input: ${inputIssue}`);
    }
    const res = mustRun("gh", [
      "issue",
      "view",
      inputIssue,
      "--json",
      "number,title,body,author,labels",
    ]);
    return [JSON.parse(res.stdout)];
  }

  return [
    {
      number: Number(process.env.EVENT_ISSUE_NUMBER),
      title: process.env.EVENT_ISSUE_TITLE || "",
      body: process.env.EVENT_ISSUE_BODY || "",
      author: { login: process.env.EVENT_ISSUE_AUTHOR || "" },
    },
  ];
}

function restoreCleanMain(createdPath) {
  if (createdPath && fs.existsSync(createdPath)) {
    // Only delete if it is untracked on current checkout, or reset below handles it.
    run("git", ["checkout", "main"]);
    const tracked = run("git", ["ls-files", "--error-unmatch", createdPath]);
    if (tracked.status !== 0 && fs.existsSync(createdPath)) {
      fs.rmSync(createdPath, { force: true });
    }
  } else {
    run("git", ["checkout", "main"]);
  }
  run("git", ["checkout", "--", path.join("data", "verified-badges.json")]);
  run("git", ["reset", "--hard", "HEAD"]);
}

async function processIssue(issue) {
  const issueNum = issue.number;
  const author = (issue.author && issue.author.login) || "unknown";
  console.log(`\n=== Processing issue #${issueNum}: ${issue.title || ""} ===`);

  run("gh", ["issue", "edit", String(issueNum), "--add-label", LABEL_NAME]);

  const parsed = parseIssueBody(issue.body);
  const missingHeadings = getMissingFormHeadings(parsed.sections);
  if (missingHeadings.length > 0) {
    const errMsg = `Missing required form fields: ${missingHeadings.join(", ")}.`;
    console.warn(`Issue #${issueNum} needs format: ${errMsg}`);
    postFormatGuide(issueNum, missingHeadings);
    return { status: "needs-format", issueNum, error: errMsg };
  }
  const { name, slug, url, repoUrl, verifyRequested, payload } = parsed;

  const policyCheck = checkPolicyCompliance(parsed);
  if (!policyCheck.allowed) {
    console.warn(`Policy rejected issue #${issueNum}: ${policyCheck.reason}`);
    run("gh", [
      "label",
      "create",
      OUT_OF_SCOPE_LABEL,
      "--color",
      "B60205",
      "--description",
      "Outside ToolVane editorial policy scope",
      "--force",
    ]);
    run("gh", ["issue", "edit", String(issueNum), "--add-label", OUT_OF_SCOPE_LABEL]);
    postComment(
      issueNum,
      `Thanks for your submission! However, we could not accept this listing under ToolVane's editorial guidelines (https://vane.toolsaid.com/terms/):\n\n> ${policyCheck.reason}\n\nToolVane focuses on developer tools, AI, DevOps, design, productivity, analytics/SEO, education, and local privacy utilities.`,
      policyCheck.reason
    );
    return { status: "failed", issueNum, error: policyCheck.reason };
  }

  if (!SLUG_RE.test(slug)) {
    const errMsg = `Invalid slug "${slug}". Slug must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ (lowercase letters, numbers, and hyphens only).`;
    postComment(
      issueNum,
      `Submission could not be processed:\n\n\`\`\`\n${errMsg}\n\`\`\`\n\nPlease update or reopen using the Tool Submission form.`,
      errMsg
    );
    return { status: "failed", issueNum, error: errMsg };
  }

  const rateLimit = checkRateLimit(author, issueNum);
  if (!rateLimit.allowed) {
    const rlMsg = `Rate limit reached: max ${MAX_SUBMISSIONS_PER_WEEK} tool submissions per ${RATE_LIMIT_WINDOW_DAYS} days per GitHub account (found ${rateLimit.count} recent submissions).`;
    console.warn(`Rate-limited issue #${issueNum} by @${author}: ${rlMsg}`);
    ensureLabel(RATE_LIMITED_LABEL, "D93F0B", "Exceeded weekly tool submission limit");
    run("gh", ["issue", "edit", String(issueNum), "--add-label", RATE_LIMITED_LABEL]);
    postComment(
      issueNum,
      `Thanks for your interest in ToolVane! To keep reviews manageable for a solo maintainer, we limit automated submissions to **${MAX_SUBMISSIONS_PER_WEEK} tools per ${RATE_LIMIT_WINDOW_DAYS} days** per GitHub account.\n\n> ${rlMsg}\n\nPlease try again in a few days!`,
      "Rate limit reached"
    );
    return { status: "rate-limited", issueNum, error: rlMsg };
  }

  const urlCheck = await checkUrlReachable(url);
  if (!urlCheck.reachable) {
    const urlMsg = `Website URL "${url}" could not be reached (${urlCheck.reason}).`;
    console.warn(`Unreachable URL on issue #${issueNum}: ${urlMsg}`);
    ensureLabel(DEAD_URL_LABEL, "B60205", "Submitted website URL is unreachable");
    run("gh", ["issue", "edit", String(issueNum), "--add-label", DEAD_URL_LABEL]);
    postComment(
      issueNum,
      `Submission paused because we could not reach your website URL:\n\n> ${urlMsg}\n\nPlease verify the URL is live over \`https://\` and reopen or resubmit using the form.`,
      urlMsg
    );
    return { status: "unreachable-url", issueNum, error: urlMsg };
  }

  const submittedHost = extractNormalizedHost(url);
  if (submittedHost && !HOST_CAP_EXEMPT.has(submittedHost)) {
    const existingForHost = countExistingToolsForHost(submittedHost, slug);
    if (existingForHost >= MAX_TOOLS_PER_HOST) {
      const capMsg = `Host "${submittedHost}" already has ${existingForHost} tools listed on ToolVane (limit: ${MAX_TOOLS_PER_HOST} listings per domain).`;
      console.warn(`Host cap reached on issue #${issueNum}: ${capMsg}`);
      ensureLabel(OUT_OF_SCOPE_LABEL, "B60205", "Outside ToolVane editorial policy scope");
      run("gh", ["issue", "edit", String(issueNum), "--add-label", OUT_OF_SCOPE_LABEL]);
      postComment(
        issueNum,
        `Thanks for your submission! To keep ToolVane balanced and diverse, we cap listings at **${MAX_TOOLS_PER_HOST} tools per domain**:\n\n> ${capMsg}`,
        capMsg
      );
      return { status: "failed", issueNum, error: capMsg };
    }
  }

  const siteQuality = await checkSiteQuality(url, payload);
  if (!siteQuality.allowed) {
    console.warn(`Site quality rejected issue #${issueNum}: ${siteQuality.reason}`);
    ensureLabel(OUT_OF_SCOPE_LABEL, "B60205", "Outside ToolVane editorial policy scope");
    run("gh", ["issue", "edit", String(issueNum), "--add-label", OUT_OF_SCOPE_LABEL]);
    postComment(
      issueNum,
      `Thanks for your submission! However, we could not accept this listing under ToolVane's editorial quality guidelines (https://vane.toolsaid.com/terms/):\n\n> ${siteQuality.reason}`,
      siteQuality.reason
    );
    return { status: "failed", issueNum, error: siteQuality.reason };
  }

  const branch = `tool/${slug}-issue-${issueNum}`;
  const existingRes = run("gh", [
    "pr",
    "list",
    "--head",
    branch,
    "--state",
    "all",
    "--json",
    "url",
    "--jq",
    ".[0].url",
  ]);
  const existingPR = existingRes.stdout.trim();
  if (existingPR) {
    console.log(`PR already exists for branch ${branch}: ${existingPR}`);
    return { status: "skipped", issueNum, prUrl: existingPR };
  }

  const targetPath = path.join("data", "tools", `${slug}.json`);
  if (fs.existsSync(targetPath)) {
    const errMsg = `A tool with slug "${slug}" already exists at ${targetPath.replace(/\\/g, "/")}.`;
    postComment(
      issueNum,
      `Submission could not be processed:\n\n\`\`\`\n${errMsg}\n\`\`\`\n\nIf this tool is already listed on ToolVane, this issue can be closed.`,
      errMsg
    );
    return { status: "failed", issueNum, error: errMsg };
  }

  let createdTarget = null;
  try {
    fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    createdTarget = targetPath;

    const valRes = run("go", ["run", "./cmd/build", "--validate-only"]);
    if (valRes.status !== 0) {
      const errOut = (valRes.stdout + "\n" + valRes.stderr).trim() || "Schema validation failed.";
      console.error(errOut);
      postComment(
        issueNum,
        `Schema validation failed for your submission:\n\n\`\`\`\n${errOut}\n\`\`\`\n\nPlease update the details and resubmit or re-trigger the workflow.`,
        errOut
      );
      return { status: "failed", issueNum, error: errOut };
    }

    const [badgeResult, starred] = await Promise.all([
      verifyBadge(slug, url, repoUrl),
      checkUserStarred(author),
    ]);
    const isFastTrack = badgeResult.verified && starred;

    mustRun("git", ["checkout", "-B", branch]);

    mustRun("git", ["config", "user.name", "github-actions[bot]"]);
    mustRun("git", ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);

    mustRun("git", ["add", targetPath]);
    let verifyNote = "⬜ Pending (defaults to `nofollow`; embed the ToolVane badge for `dofollow` + Verified tick)";
    if (badgeResult.verified) {
      mustRun("git", ["add", path.join("data", "verified-badges.json")]);
      verifyNote = `✅ Verified via \`${badgeResult.source}\` (**dofollow** unlocked)`;
    }
    const starNote = starred ? "✅ Starred" : `⬜ Not starred yet ([Star ${REPO_OWNER}/${REPO_NAME}](https://github.com/${REPO_OWNER}/${REPO_NAME}))`;
    const queueNote = isFastTrack
      ? "🚀 **Fast-Track** (~24h priority review + `dofollow`)"
      : "Standard Queue (7–14 days)";

    mustRun("git", ["commit", "-m", `feat(tool): add ${slug} (from #${issueNum})`]);
    mustRun("git", ["push", "origin", `HEAD:refs/heads/${branch}`]);

    const cleanName = name.replace(/[\r\n]+/g, " ");
    const repoRelTarget = targetPath.replace(/\\/g, "/");
    const prBody = [
      `Automated tool submission generated from #${issueNum} (submitted by @${author}).`,
      "",
      `- File: \`${repoRelTarget}\``,
      "- Validated with `go run ./cmd/build --validate-only`",
      "",
      "| Check | Status |",
      "| :--- | :--- |",
      `| GitHub Star | ${starNote} |`,
      `| ToolVane Badge (\`dofollow\`) | ${verifyNote} |`,
      `| Review Queue | ${queueNote} |`,
      "",
      `Closes #${issueNum}`,
    ].join("\n");

    const prRes = mustRun(
      "gh",
      ["pr", "create", "--base", "main", "--head", branch, "--title", `Add tool: ${cleanName}`, "--body-file", "-"],
      { input: prBody }
    );
    const prUrl = prRes.stdout.trim();
    console.log(`Created PR for #${issueNum}: ${prUrl}`);

    const labelsToAdd = [];
    if (badgeResult.verified) {
      ensureLabel(VERIFIED_LABEL, "0E8A16", "ToolVane badge verified on website or README (dofollow)");
      labelsToAdd.push(VERIFIED_LABEL);
    }
    if (starred) {
      ensureLabel(STARRED_LABEL, "FBCA04", "Submitter starred the ToolVane repository");
      labelsToAdd.push(STARRED_LABEL);
    }
    if (isFastTrack) {
      ensureLabel(FAST_TRACK_LABEL, "5319E7", "Starred + Verified badge — priority 24h review");
      labelsToAdd.push(FAST_TRACK_LABEL);
    } else if (!badgeResult.verified && !starred) {
      ensureLabel(STANDARD_QUEUE_LABEL, "C5DEF5", "Standard review queue (nofollow until badge verified)");
      labelsToAdd.push(STANDARD_QUEUE_LABEL);
    }
    if (labelsToAdd.length > 0) {
      const labelArg = labelsToAdd.join(",");
      run("gh", ["pr", "edit", prUrl, "--add-label", labelArg]);
      run("gh", ["issue", "edit", String(issueNum), "--add-label", labelArg]);
    }

    const checklistLines = [
      "| Check | Status |",
      "| :--- | :--- |",
      `| GitHub Star | ${starNote} |`,
      `| ToolVane Badge (\`dofollow\`) | ${verifyNote} |`,
      `| Review Queue | ${queueNote} |`,
    ];
    let upgradeNote = "";
    if (!isFastTrack) {
      upgradeNote = [
        "",
        "### Want Fast-Track (~24h) + a `dofollow` backlink?",
        `1. ⭐ Star [${REPO_OWNER}/${REPO_NAME}](https://github.com/${REPO_OWNER}/${REPO_NAME}) on GitHub.`,
        `2. Embed the [ToolVane badge](https://vane.toolsaid.com/badges/) on your site or README (unverified listings default to \`nofollow\`).`,
        "",
        "```markdown",
        `[![Featured on ToolVane](https://vane.toolsaid.com/static/badge.svg)](https://vane.toolsaid.com/tool/${slug}/)`,
        "```",
        verifyRequested && !badgeResult.verified
          ? "\n*(We checked your site/README just now and didn't detect the badge yet — once added, our daily verifier upgrades you automatically!)*"
          : "",
      ]
        .filter((line) => line !== "")
        .join("\n");
    }

    postComment(
      issueNum,
      `Thanks for your submission! A Pull Request has been created and validated automatically: ${prUrl}\n\n${checklistLines.join("\n")}${upgradeNote}`
    );

    return { status: "created", issueNum, prUrl };
  } finally {
    restoreCleanMain(createdTarget);
  }
}

async function main() {
  if ((process.env.EVENT_MODE || "") === "format-guard") {
    runFormatGuard();
    return;
  }
  ensureLabelExists();
  const issues = resolveTargetIssues();
  if (issues.length === 0) {
    console.log("No matching tool submission issues found.");
    return;
  }

  const isBatch =
    (process.env.EVENT_NAME || "") === "workflow_dispatch" &&
    (!(process.env.INPUT_ISSUE || "").trim() || (process.env.INPUT_ISSUE || "").trim().toLowerCase() === "all");

  const results = [];
  for (const issue of issues) {
    try {
      results.push(await processIssue(issue));
    } catch (err) {
      console.error(`Error processing issue #${issue.number}:`, err.message);
      results.push({ status: "failed", issueNum: issue.number, error: err.message });
    }
  }

  console.log("\n=== Summary ===");
  for (const r of results) {
    console.log(`#${r.issueNum}: ${r.status}${r.prUrl ? ` (${r.prUrl})` : ""}${r.error ? ` - ${r.error}` : ""}`);
  }

  const failures = results.filter((r) => r.status === "failed");
  if (!isBatch && failures.length > 0) {
    process.exit(1);
  }
}

module.exports = {
  parseIssueBody,
  getMissingFormHeadings,
  checkPolicyCompliance,
  checkSiteQuality,
  extractNormalizedHost,
  countExistingToolsForHost,
  MAX_TOOLS_PER_HOST,
  HOST_CAP_EXEMPT,
  containsToolVaneBacklink,
  checkUrlReachable,
  checkUserStarred,
  checkRateLimit,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
