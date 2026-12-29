#!/usr/bin/env node
// Compare package-lock.json between two git refs and flag what a reviewer should look at.
// Read-only: it only runs `git show`.
//
// Usage: node .claude/skills/review-dependabot-pr/lockdiff.mjs <base-ref> <head-ref> [--json]
//   e.g. node .claude/skills/review-dependabot-pr/lockdiff.mjs origin/main origin/dependabot/npm_and_yarn/zod-4.6.7
//
// Exit code: 0 = nothing flagged, 1 = at least one flag (read the report), 2 = usage or git error.
//
// Why: a Dependabot title names one or two packages, but the lockfile can move many more.
// The supply-chain signals (a new install script, a tarball from outside the npm registry,
// a changed integrity hash for a version that did not change) only show up in the lockfile.
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const [baseRef, headRef] = args.filter((a) => a !== '--json');
if (!baseRef || !headRef) {
  console.error('usage: lockdiff.mjs <base-ref> <head-ref> [--json]');
  process.exit(2);
}

const REGISTRY = 'https://registry.npmjs.org/';

function readLock(ref) {
  try {
    const text = execFileSync('git', ['show', `${ref}:package-lock.json`], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    return JSON.parse(text).packages ?? {};
  } catch (err) {
    console.error(`cannot read package-lock.json at ${ref}: ${err.message}`);
    process.exit(2);
  }
}

// Lockfile v3 keys look like "node_modules/a/node_modules/b"; the package name is the last segment.
const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);

const base = readLock(baseRef);
const head = readLock(headRef);

const added = [];
const removed = [];
const changed = [];
const flags = [];

for (const [key, h] of Object.entries(head)) {
  if (key === '' || h.link) continue; // root project and workspace links
  const b = base[key];
  const name = nameOf(key);
  if (h.resolved && !h.resolved.startsWith(REGISTRY)) {
    flags.push(`${name}@${h.version}: resolved outside the npm registry (${h.resolved})`);
  }
  if (!b) {
    added.push(`${name}@${h.version}${h.dev ? ' (dev)' : ''}`);
    if (h.hasInstallScript) flags.push(`${name}@${h.version}: new package with an install script`);
    continue;
  }
  if (b.version !== h.version) {
    changed.push(`${name} ${b.version} -> ${h.version}${h.dev ? ' (dev)' : ''}`);
    if (h.hasInstallScript && !b.hasInstallScript) {
      flags.push(`${name}@${h.version}: gained an install script (it had none at ${b.version})`);
    }
  } else if (b.integrity && h.integrity && b.integrity !== h.integrity) {
    flags.push(`${name}@${h.version}: integrity changed but the version did not`);
  }
}
for (const [key, b] of Object.entries(base)) {
  if (key === '' || b.link) continue;
  if (!head[key]) removed.push(`${nameOf(key)}@${b.version}`);
}

const report = { baseRef, headRef, changed, added, removed, flags };
if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const section = (title, items) =>
    console.log(`\n${title} (${items.length})${items.length ? '\n  ' + items.join('\n  ') : ''}`);
  console.log(`lockfile diff ${baseRef} -> ${headRef}`);
  section('Changed', changed);
  section('Added', added);
  section('Removed', removed);
  section('FLAGS', flags);
}
process.exit(flags.length ? 1 : 0);
