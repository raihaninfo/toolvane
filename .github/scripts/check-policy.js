#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { checkPolicyCompliance } = require("./issue-to-pr.js");

const toolsDir = path.join("data", "tools");
const files = fs
  .readdirSync(toolsDir)
  .filter((f) => f.endsWith(".json"))
  .sort();

const violations = [];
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
}

if (violations.length > 0) {
  console.error(`Editorial policy check failed (${violations.length} violation(s)):`);
  for (const v of violations) {
    console.error(`- ${v.file} (${v.name}): ${v.reason}`);
  }
  process.exit(1);
}

console.log(`Editorial policy check passed for ${files.length} tools.`);
