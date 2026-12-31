---
name: review-dependabot-pr
description: Review, test and (when every safety gate passes) squash-merge one Dependabot PR at a time. Reads the changelog against our usage, checks the lockfile for supply-chain signals, verifies locally, fills test gaps with dependency-tests, then merges or hands off with a reason. Also breaks the "every PR fails the audit" deadlock with one combined fix PR. Use when asked to review, test or merge Dependabot PRs. Pass "dry-run" to review and report only.
---

# Review, test and merge a Dependabot PR

Use this skill on one PR at a time, oldest first, after `triage-dependabot` has sorted them into lanes. Neighbouring skills:

| Need                                     | Skill                                                 |
| ---------------------------------------- | ----------------------------------------------------- |
| Which PRs first, and why                 | `triage-dependabot` (read-only)                       |
| Tests that pin how we use a package      | `dependency-tests`                                    |
| Sync / wait for CI / squash-merge steps  | `merge-open-prs` steps 1–5 (this skill links to them) |
| Diagnose ERESOLVE / peer-family failures | `handle-dependabot` **Diagnose**                      |

**Merging is a decision this skill makes only when the user has asked for merges** (e.g. "review and merge the Dependabot PRs") and **every gate in step 5 passes**. Otherwise it reports a verdict. With `dry-run`, never comment, push, label or merge.

## Hard rules

- Never `--admin`, never force-push, never edit `.github/workflows/*`, rulesets or `dependabot.yml`, never push to `main`.
- Never merge a PR you authored (a combined or superseding PR is yours). Get it green and hand it to the user with the exact `gh pr merge` command.
- Never merge with a failing, pending or missing required check (`Quality Checks`, `Production Dependency Audit`, `Dependency Review`). Seeded/unauth E2E aren't required, but you must still treat them as a gate.
- Never read `.env*`. Seeded E2E needs secrets: rely on CI's E2E matrix and say so.
- `gh run rerun` reruns a stale merge commit: use `@dependabot rebase` instead.
- Stop after 2 consecutive failures, or when a failure is systemic (the same step fails on `main`).

## 1. Gather

```bash
N=<pr>
gh pr view $N --json number,title,author,headRefName,headRefOid,files,body,mergeStateStatus,labels,url
gh pr checks $N
gh api "repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100" \
  --jq '.[]|[.number,.security_advisory.severity,.dependency.package.name,.security_vulnerability.first_patched_version.identifier,.security_advisory.ghsa_id]|@tsv'
```

Note: the packages and versions from the title, whether it fixes an open alert, which files changed, whether `main` is red (`gh run list --branch main --limit 5`).

Check `state` is `OPEN` first. Dependabot closes PRs as "up-to-date now" when `main` catches up (a security PR closes once the known advisories are fixed), but the `dependabot/...` branch stays. Reviewing that branch is then reviewing nothing.

## 2. Review

Answer every row. A "no" in a **stop** row gives the verdict NEEDS HUMAN.

| Check                 | How                                                                                                                                                                                                 | Stop if                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Scope                 | `files` is only `package.json` and/or `package-lock.json` (Actions PRs: only `.github/workflows/*` version pins)                                                                                    | anything else changed                                                            |
| Lockfile              | `node .claude/skills/review-dependabot-pr/lockdiff.mjs origin/main origin/<headRefName>` (exit 1 = flags)                                                                                           | any flag: install script, non-registry tarball, integrity change at same version |
| Size of jump          | semver from the title; a 0.x minor counts as a major                                                                                                                                                | major bump (send to the monthly slot, `handle-dependabot` Ignore/Supersede)      |
| Release notes         | `gh pr view $N --json body --jq .body` → read `Release notes` / `Changelog`; list breaking, deprecation and behaviour changes                                                                       | a listed change touches an API we call (next row)                                |
| Our usage             | `grep -rn "from '<pkg>" src tests`; for a transitive package, `npm ls <pkg>` gives the direct parent we use                                                                                         | —                                                                                |
| Releaser / provenance | a "Maintainer changes" note in the body, or triage said "new releaser": `npm view <pkg>@<new> dist.attestations --json` and compare `repository` with the previous version (`npm view <pkg>@<old>`) | no attestation **and** a new publisher; report "possible supply-chain risk"      |
| Human-only list       | `next`, `next-auth`, `react`, `react-dom`, `@mui/*`, `caloohpay`, `typescript`                                                                                                                      | on the list and not a patch (see step 5)                                         |

For a security PR, also say which advisory it fixes (`ghsa_id`, severity) and whether the new version reaches `first_patched_version`.

## 3. Test

Test in a throwaway worktree so the main checkout and your branch stay untouched:

```bash
git fetch origin
git worktree add ../dep-$N origin/<headRefName> --detach
cd ../dep-$N && npm ci && TZ=UTC npm run verify
npx jest --findRelatedTests $(grep -rlE "from '<pkg>" src | tr '\n' ' ')   # the suites that exercise this package
cd - && git worktree remove ../dep-$N
```

- A jest `worker … SIGSEGV` on an unrelated suite is a local flake: rerun with `npx jest --ci --runInBand`.
- Run `verify` with `TZ=UTC` (CI runs on UTC). Some suites read the machine timezone, e.g. `analyticsUtils` › "should not count shifts that do not qualify as OOH" fails on UTC+5:30. If a failure goes away under `TZ=UTC` and also happens on `main`, it isn't caused by the bump. Report it as a separate issue, don't block the PR on it.
- **Coverage gap**: if step 2 found a changed API that we call but no test exercises it (`--findRelatedTests` finds nothing, or nothing asserts on that behaviour), run `dependency-tests` before merging. A minor or patch bump of a package we call directly with **zero** related tests is a gap, whatever the release notes say.
- CI covers seeded E2E in chromium/firefox/webkit. If the package renders UI (`@mui/*`, `@fullcalendar/*`, `ag-grid-*`, `recharts`), wait for E2E to pass rather than treating it as optional.

## 4. Diagnose a failing check

Get the failing step with `gh run view <run-id> --log-failed | grep -iE "error|ERESOLVE|peer|vulnerab" | head -30`.

| Symptom                                                                                                          | Meaning                                                                                                   | Action                                         |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `Production Dependency Audit` fails, and `npm audit --omit=dev` on `main` lists advisories in **other** packages | **Audit deadlock**: the gate audits the whole production tree, so each PR fixing one advisory still fails | **Combined security PR** (below)               |
| `Production Dependency Audit` fails on an advisory in **this PR's** package                                      | the new version isn't patched yet                                                                         | NEEDS HUMAN; wait for the upstream fix         |
| `ERESOLVE`, peer split, `tsc` overload errors                                                                    | family split                                                                                              | `handle-dependabot` **Diagnose** / Supersede   |
| Only E2E fails, in one browser                                                                                   | maybe flaky                                                                                               | `e2e-triage`; a real regression is NEEDS HUMAN |
| Same step fails on `main`, and it's not the audit deadlock                                                       | systemic                                                                                                  | stop the run, report                           |

### Combined security PR (audit deadlock)

1. On `main` in a worktree: `npm audit --omit=dev --json` → the list of vulnerable production packages and their fixed versions.
2. Branch `fix/prod-audit-<yyyy-mm-dd>` from `origin/main`. Bump each **direct** dependency named in the Dependabot PRs to its PR's version with `npm install --ignore-scripts <pkg>@<version>` (keep the range prefix in `package.json`). Group peers together (`next` + `eslint-config-next`). For **transitive** packages, run `npm audit fix --omit=dev --ignore-scripts`, never `--force`.
3. Check: `npm audit --omit=dev --audit-level=high` passes; `lockdiff.mjs origin/main HEAD` has no flags and no major jumps you didn't intend; `npm run verify` passes.
4. Commit one bump per commit (Conventional Commit, the body names the GHSA ids and says why), push, `gh pr create` listing every Dependabot PR it covers.
5. This PR is yours: **the user merges it**. After it lands, `@dependabot rebase` each covered PR. Dependabot closes those that are now no-ops. Close the ones it doesn't with `gh pr close N --comment "Superseded by #M"`, after confirming `main` has the version.

## 5. Decide

| Verdict         | When                                                                                                                                                          | Action                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **MERGE**       | every gate below passes                                                                                                                                       | step 6                                                                             |
| **CLOSE**       | `main` already has the target version, or a newer open PR or your combined PR covers every package in it                                                      | `gh pr close N --comment "Superseded by #M"` (only when the user asked for merges) |
| **SUPERSEDE**   | audit deadlock or peer split                                                                                                                                  | combined / superseding PR; the user merges it                                      |
| **NEEDS HUMAN** | a stop row in step 2, a major bump, a human-only package above patch level, a behaviour change in an API we use with no test you could add, or a real failure | report the reason and the exact next action                                        |

Gates for MERGE, all required:

1. Step 2 shows no stop rows. The lockfile diff has no flags.
2. `npm run verify` passed locally on the PR head, and the related suites ran (step 3).
3. Every CI check started after the latest sync passed. "Canceled by Ignored Build Step" from Vercel counts as a pass. A `Vercel` failure with "Deployment rate limited" needs the user's OK.
4. The head is up to date with `main` (`gh api repos/{owner}/{repo}/compare/main...<headRefOid> --jq .behind_by` is `0`), and `mergeable` is `MERGEABLE`.
5. Human-only packages: allowed only for a **patch** bump that fixes an open alert, with green CI including E2E, `verify` passing locally, and no behaviour change in the release notes. Flag it in the report so the user can eyeball it. Minors and majors of these go to NEEDS HUMAN.

## 6. Merge

Follow `merge-open-prs` steps 1, 3 and 5: `@dependabot rebase` if behind, wait for checks in the background, then `gh pr merge $N --squash --delete-branch --match-head-commit <verified sha>`, and confirm `state` is `MERGED`. `--match-head-commit` makes GitHub refuse the merge if the head moved after you verified it.

A rebase can **change the target version**: Dependabot re-resolves the range, so #147 went from 7.90.0 to 7.94.0. After every rebase, re-read the title and `lockdiff.mjs`. If a version changed, repeat step 2 for the new release notes and publisher, and step 3 on the new head. Dependabot also ignores `@dependabot rebase` sometimes (#147 needed three). If nothing has happened after ~10 minutes, comment again rather than editing the branch. A PR that turns `CLOSED` mid-merge was superseded by Dependabot. Re-list and take the replacement. Every merge moves `package-lock.json`, so re-check the next PR's `behind_by`. Never batch.

## Report

One row per PR:

```text
PR | packages | verdict | evidence (alert, release-note finding, lockdiff, verify, CI) | next action
```

Then list, separately: PRs awaiting the user's merge (with the command), PRs closed as superseded, and any follow-up (e.g. "add `@dependabot ignore <pkg> major version`"). After any merge, confirm `main`'s CI is green and `npm audit --omit=dev --audit-level=high` passes.
