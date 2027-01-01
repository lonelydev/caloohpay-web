/**
 * Notices a browser engine itself logs as console warnings. Page code doesn't cause them,
 * so they say nothing about the app, and console checks in specs must not fail on them.
 *
 * Each notice is matched exactly, and only in the browser that logs it, so the same text
 * from our code or from another browser still fails the test.
 */
const FIREFOX_ENGINE_NOTICES = [
  // Firefox defers a promise resolution as a security mitigation and logs this. It's
  // informational: https://source.firefox.dev/docs/dom/promise/safe-promise-resolve.html
  // First seen with the Firefox shipped in @playwright/test 1.65.
  /^\[JavaScript Warning: "The execution of microtasks on this page was reordered to avoid unsafe execution\." \{file: "[^"]*" line: 0\}\]$/,
];

/**
 * Pass the `browserName` fixture. The projects use `devices['Desktop Firefox']`, which sets
 * `defaultBrowserType`, not `browserName`, so `test.info().project.use` can't tell.
 */
export function isBrowserEngineNotice(browserName: string | undefined, text: string): boolean {
  return browserName === 'firefox' && FIREFOX_ENGINE_NOTICES.some((notice) => notice.test(text));
}
