# Known bugs

Defects found by the Playwright e2e suite (`e2e/`) and not yet fixed. Each one is pinned by a test that asserts the **correct** behavior and is marked `test.fail(true, 'BUG: …')`, so the suite stays green while the bug exists.

**When you fix one:** its test starts failing with an "expected to fail, but passed" error. Delete that test's `test.fail(...)` line, then remove the bug's entry here.

| # | Bug | Area | Severity | Pinned by |
|---|---|---|---|---|
| 1 | Saving Settings mid-phase shows the wrong remaining time | Timer | Medium | [settings.e2e.ts:111](../e2e/settings.e2e.ts#L111), [:122](../e2e/settings.e2e.ts#L122) |
| 2 | Reset and phase completion discard custom durations | Timer | Medium (needs decision) | [settings.e2e.ts:133](../e2e/settings.e2e.ts#L133), [:143](../e2e/settings.e2e.ts#L143) |
| 3 | Sign-in error persists after closing and reopening the dialog | Auth | Low | [auth.e2e.ts:316](../e2e/auth.e2e.ts#L316) |
| 4 | Caught Pokémon cards can't be opened with the keyboard | Collection (a11y) | Medium | [collection.e2e.ts:235](../e2e/collection.e2e.ts#L235) |
| 5 | Replayed `POST /api/cycles` returns a different `caughtAt` | API | Cosmetic | [api.e2e.ts:194](../e2e/api.e2e.ts#L194) |

---

## 1. Saving Settings mid-phase shows the wrong remaining time

**Symptom.** While a phase is paused, or during a break, opening Settings and clicking *Save and apply* (even with no edits) changes the display to the focus length (e.g. `25:00`):
- Paused focus at `20:00` → shows `25:00` until *Resume*. Resume restores the correct time, because it recomputes from the deadline.
- Paused short break at `04:00` → shows `25:00` with the caption "Short break".
- Running break → shows `25:00` for up to one second, until the next tick corrects it.

**Reproduce.** Start a focus session → wait → *Pause* → *Settings* → *Save and apply*.

**Root cause.** `SET_DURATION` always sets `remaining` to the new focus duration, whatever the `status` and `phase` ([timerReducer.ts:119-126](../src/client/features/timer/timerReducer/timerReducer.ts#L119-L126)). Settings dispatches it on every save ([TimerSettings.tsx](../src/client/features/timer/components/TimerSettings/TimerSettings.tsx)).

**Suggested fix.** Only update `remaining` when `status === 'IDLE' && phase === 'FOCUS'`. Otherwise leave the in-flight phase untouched.

## 2. Reset and phase completion discard custom durations

**Symptom.** Set focus to 10 minutes and short break to 3. Then:
- Press *Reset* during a session → the timer shows `25:00`, and the next break is `05:00`.
- Or let any phase finish → the same happens: durations go back to 25 / 5 / 15.

The saved durations survive a page reload, but not a reset. In practice, custom settings last for exactly one phase.

**Root cause.** `RESET` returns `{ ...initialTimerState }` wholesale, defaults included ([timerReducer.ts:111-114](../src/client/features/timer/timerReducer/timerReducer.ts#L111-L114)). Both the *Reset* button and the automatic reset after a completed phase ([useCycleRecorder.ts:72](../src/client/features/timer/TimerContext/useCycleRecorder.ts#L72)) dispatch it.

**Needs a decision.** Wiping durations on logout (`useAccountSync`) may be intended. Wiping them after every completed phase almost certainly isn't. If the manual *Reset* button is also meant to keep settings, a fix could keep `focusDuration` / `shortBreakDuration` / `longBreakDuration` in `RESET` and add a separate action (e.g. `RESET_ALL`) for logout. The two pinning tests are separate, so either case can be resolved on its own.

## 3. Sign-in error persists after closing and reopening the dialog

**Symptom.** Enter an invalid email (e.g. `a@b`) → "Invalid email" appears. Close the dialog and open it again → the empty form still shows "Invalid email". The same happens with "Invalid code", "Too many attempts", etc.

**Root cause.** The error lives in `AuthContext` (`auth.error`). It is cleared only by `AUTH_LOADING`, `AUTH_SUCCESS` and `AUTH_LOGOUT` ([authReducer.ts](../src/client/features/auth/authReducer/authReducer.ts)). The dialog's close handler resets only its local form state ([Login.tsx:22](../src/client/features/auth/components/Login/Login.tsx#L22)).

**Suggested fix.** Add an `AUTH_CLEAR_ERROR` action and dispatch it from `handleCloseLogin`, or keep the error in `Login`'s local state.

## 4. Caught Pokémon cards can't be opened with the keyboard (accessibility)

**Symptom.** In the Collection, a caught Pokémon's details open only on mouse click or tap. Tab never focuses the cards, and Enter/Space do nothing.

**Root cause.** Caught cards are plain `<div onClick>` elements with no `role`, `tabIndex` or key handler ([CollectionGrid.tsx:24](../src/client/features/pokemon/components/Collection/CollectionGrid.tsx#L24)).

**Suggested fix.** Render the caught card as a `<button type="button">` with an accessible name (e.g. "Pikachu, caught 2 times"). That gives focus, Enter/Space and screen-reader semantics for free.

## 5. Replayed `POST /api/cycles` returns a different `caughtAt` (cosmetic)

**Symptom.** Posting the same `cycleId` twice is correctly idempotent: the first call returns 201, the second 200, with the same species and one catch row. However, the first response returns `caughtAt` with milliseconds (`…:47.383Z`), and the replay returns `…:47.000Z`.

**Root cause.** The 201 path echoes the in-memory `Date` ([cycles.ts:138](../src/server/api/cycles.ts#L138)). The replay path reads the stored row, and SQLite timestamp columns (`mode: 'timestamp'`) keep whole seconds only ([cycles.ts:100](../src/server/api/cycles.ts#L100)).

**Suggested fix.** Truncate `now` to whole seconds before inserting and echoing it, or return the inserted row's value from the transaction.

---

## Not bugs (intentional, checked)

- **The login nudge's "Sign in" button only closes the dialog** and doesn't open the sign-in form. This is documented in `CatchReveal.tsx`: there's no lifted Login state to open it programmatically.
- **`COMPLETE_SESSION` is unhandled in the timer reducer.** This is intentional and has a unit test asserting it (see CLAUDE.md).
- **In dev mode, the browser console reports a CSP violation for an inline script.** It comes from Bun's dev/HMR HTML injection, not the app, and the production build doesn't have it.
