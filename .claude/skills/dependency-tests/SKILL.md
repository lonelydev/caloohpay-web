---
name: dependency-tests
description: Write characterization tests that pin how caloohpay-web uses a third-party package (request building, parsing, validation, rendering), so a dependency bump that changes behaviour fails a test instead of production. Tests must pass on main first, then on the bump. Use when review-dependabot-pr finds a package we call with no real test coverage, before a risky bump, or when asked to add tests around a dependency.
---

# Tests that pin our use of a dependency

A Dependabot PR is only as safe as the tests that exercise the package it bumps. A suite that does `jest.mock('<our wrapper>')` proves nothing about the package. This skill finds that gap and closes it with **characterization tests**: tests that record how the code behaves today, through the real package.

Style, file placement and the no-network rule are the same as the `test-writer` agent (`.claude/agents/test-writer.md`): colocated `__tests__/`, `describe('given …')` / `it('should …')`, AAA, RTL queries by role/label, `@/` imports, no `any`.

## 1. Find the gap

```bash
PKG=<package>
npm ls $PKG                                   # transitive? the parent listed under the root is what we call
FILES=$(grep -rlE "from '$PKG(/[^']*)?'" src) # our importers (use the parent for a transitive package)
npx jest --listTests --findRelatedTests $FILES
grep -rn "jest.mock('$PKG'\|jest.mock('@/lib/" $(npx jest --listTests --findRelatedTests $FILES)
```

There's a gap when:

- no related suite exists, or
- every related suite mocks the package or our wrapper around it (e.g. `src/app/api/**` tests mock `@/lib/api/pagerduty`, so they never run `axios`), or
- the release notes name a changed behaviour (default, parser, serialization, validation message, render output) and no test asserts on it.

Write tests only for behaviour **we rely on**, not for the package's own features.

## 2. What to pin, by kind of package

| Kind                                                                | Pin through the real package                                                                                                      | Mock only                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| HTTP client (`axios`, `follow-redirects`)                           | final URL, query params, headers (incl. the auth header from `getPagerDutyAuthHeader`), timeout, JSON parsing, error on bad shape | the transport: a custom `adapter` returning a canned response           |
| Validation (`zod`, `@hookform/resolvers`)                           | accepted and rejected inputs at the edges (min/max, coercion), the error message the user sees                                    | nothing                                                                 |
| Forms (`react-hook-form`)                                           | submit with valid data calls the handler with typed values; invalid data shows the field error, keyboard path works               | the store or API the form writes to                                     |
| Dates (`luxon`)                                                     | explicit IANA zones, DST and month-end boundaries, fixed ISO inputs                                                               | the clock (`jest.useFakeTimers().setSystemTime(…)`)                     |
| UI libraries (`@mui/*`, `@fullcalendar/*`, `recharts`, `ag-grid-*`) | accessible names, roles, visible text and the events we handle (click a day, change a field)                                      | data fetching                                                           |
| Payment engine (`caloohpay`)                                        | totals for a fixed period through `@/lib/caloohpay`, incl. Friday–Sunday weekend and a month boundary                             | nothing. Never reimplement the rule in the test: assert on known totals |

The transport mock for axios keeps the real request pipeline (config merging, param serialization, `transformResponse`) and stays off the network:

```ts
import axios, { type AxiosAdapter } from 'axios';

const adapter: jest.MockedFunction<AxiosAdapter> = jest.fn(async (config) => ({
  data: JSON.stringify({ schedule: { id: 'P123' } }), // a string, so axios's own JSON parsing runs
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  config,
}));
beforeEach(() => {
  axios.defaults.adapter = adapter; // axios.create() copies defaults, so set this before constructing the client
});
```

## 3. Prove the tests describe today's behaviour

1. Branch from `origin/main` (`test/<pkg>-characterization`), not from the Dependabot branch. Tests that only pass on the new version don't characterize anything.
2. Write the tests, run `npx jest <file>`: they must **pass on `main`**.
3. Sanity check that they can fail: break the behaviour on purpose (e.g. change a param name in the wrapper), watch the test fail, and revert. A test that can't fail is not a gate.
4. Check them against the bump without committing to its branch:

   ```bash
   git worktree add ../dep-check origin/<dependabot-branch> --detach
   cp <test files> ../dep-check/<same paths>
   cd ../dep-check && npm ci && npx jest <files>; cd - && git worktree remove --force ../dep-check
   ```

   - Pass on both: the bump keeps the behaviour we rely on. Say so in the review.
   - Fail on the bump only: a real behaviour change. Verdict NEEDS HUMAN. Quote the failure and the release note that explains it.

5. `npm run lint && npm run type-check`, then commit: `test(<area>): pin <behaviour> through the real <pkg>`. The body says which bump prompted it and what the old tests missed (e.g. "route tests mock the PagerDuty client, so an axios upgrade ran no axios code").
6. If the bump goes into a combined or superseding PR of yours, put the test commit **first** on that branch, before any version change. The history then shows the tests passing on the old version, and the deadlocked audit gate doesn't strand a separate test PR. Otherwise, open the PR with `prepare-pr`. It's your PR: **the user merges it**. Merging the Dependabot PR doesn't need to wait for it if step 4 passed, and the report says so.

## Rules

- No network, no real tokens. Fixture tokens look fake (`'test-token'`).
- Don't change source code to make it testable unless the change is tiny and needed. Say why in the commit.
- Don't add dependencies (e.g. `axios-mock-adapter`, `msw`) for this: a custom adapter or `jest.fn` is enough.
- Keep each test about one behaviour we rely on. If you can't name the user-visible effect, don't write the test.
