// Password reset, on the screens people actually use.
//
// Why this suite exists: the reported defect was "Send Password Reset Email" on
// /settings?tab=password answering "Could not send reset email." on the live
// site. The pure rules are tested in `verify-password-reset.mjs`, but nothing
// rendered the screens and pressed the button. The first time a screen was
// driven for real, it sent two emails for one tap, could swallow the cause of
// a failure in a retry, and locked "Try again" for a minute after a
// rate-limit answer. Those are the checks below: the real components, in a real
// DOM, pressed the way a person presses them, with Firebase replaced by a
// stand-in whose every answer a test chooses.
//
//   node scripts/verify-password-reset-screens.mjs
//
// No network, no Firebase project, no browser. `ui-harness.mjs` explains how the
// screens are mounted; the checks themselves are in `password-reset-ui.cases.mjs`.
// The checks run in this process (see the end of this file for why).

import { fileURLToPath } from 'node:url';
import { developmentEnvironment, runSuiteInThisProcess } from './ui-harness.mjs';

// The checks run here, in this process, each against a freshly emptied
// document — not in a second process, as they did until the child that was
// started for that was seen to wait for ever without running one of them
// (see `runSuiteInChild` in ui-harness.mjs). The same checks, the same order,
// the same way of reporting; `developmentEnvironment()` only starts this
// command once more with NODE_ENV=development when it was started without it.
const suite = fileURLToPath(new URL('./password-reset-ui.cases.mjs', import.meta.url));
const { passed, failures } = await developmentEnvironment(() => runSuiteInThisProcess(suite, {}));

if (failures.length) {
  console.error(`\n${failures.length} password-reset UI check(s) failed:\n`);
  for (const failure of failures) console.error(`  ✗ ${failure.name}\n    ${String(failure.error?.message || failure.error).split('\n').join('\n    ')}\n${process.env.FAILURE_STACKS ? String(failure.error?.stack || '').split('\n').slice(1, 8).join('\n') + '\n' : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\n${passed} password-reset UI checks passed.`);
}
