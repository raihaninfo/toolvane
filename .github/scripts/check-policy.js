#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const {
  checkPolicyCompliance,
  extractNormalizedHost,
  MAX_TOOLS_PER_HOST,
  HOST_CAP_EXEMPT,
} = require("./issue-to-pr.js");

const toolsDir = path.join("data", "tools");
const files = fs
  .readdirSync(toolsDir)
  .filter((f) => f.endsWith(".json"))
  .sort();

const violations = [];
const hostMap = new Map();
for (const file of files) {
  const fullPath = path.join(toolsDir, file);
  const raw = fs.readFileSync(fullPath, "utf8");
  const data = JSON.parse(raw);
  const result = checkPolicyCompliance({
    name: data.name,
    url: data.url,
    payload: data,
  });
  if (!result.allowed) {
    violations.push({ file: `data/tools/${file}`, name: data.name, reason: result.reason });
  }
  const host = extractNormalizedHost(data.url);
  if (host && !HOST_CAP_EXEMPT.has(host)) {
    const list = hostMap.get(host) || [];
    list.push({ file: `data/tools/${file}`, name: data.name });
    hostMap.set(host, list);
  }
}

for (const [host, entries] of hostMap.entries()) {
  if (entries.length > MAX_TOOLS_PER_HOST) {
    const names = entries.map((e) => e.file).join(", ");
    violations.push({
      file: entries[entries.length - 1].file,
      name: host,
      reason: `Host "${host}" exceeds max ${MAX_TOOLS_PER_HOST} listings (${entries.length} found: ${names}).`,
    });
  }
}

if (violations.length > 0) {
  console.error(`Editorial policy check failed (${violations.length} violation(s)):`);
  for (const v of violations) {
    console.error(`- ${v.file} (${v.name}): ${v.reason}`);
  }
  process.exit(1);
}

console.log(`Editorial policy check passed for ${files.length} tools.`);
