# Phase 1 self-review

Reviewed on 6 Dec 2026, against version 2.6.0 as deployed to development. I read every file in `src/` against the project's security and design rules, DECISIONS.md (D1 to D23 and the 20 smaller decisions) and PLAN.md. Every finding had a proposed fix. Their status after Phase 1.1 is in the next section.

**Severity scale**

| Level | Meaning |
| --- | --- |
| Critical | Defeats what the product promises, in a realistic scenario, in enforce mode |
| High | A rule is not enforced where it should be, or a common failure leaves a request stuck or the record wrong |
| Medium | A real gap that needs an unusual failure or a later phase to bite |
| Low | Data quality, cost, wording or an edge case |

Line numbers are those of the files as they stand now.

## Status after Phase 1.1

Phase 1.1 was built on 6 Dec 2026 from your answers Q1 to Q12. The line numbers below this section refer to 2.6.0, before the fixes. Decisions are in DECISIONS.md, D24 to D31, and the Phase 1.1.1 section.

The last column is from your site test of 1.1 on 2.7.0 in Enforce mode (TESTING.md, "Phase 1.1 site results"). "Tests only" means no site script reaches it; its unit or forge tests cover it.

| # | Status | What changed | Site-tested (2.7.0) |
| --- | --- | --- | --- |
| 1 | **Partly fixed; rest in Phase 2** | The agent panel shows "Verifying: <person>. Reset or change only this account", and the success message and the verified banner name the same account. A validator can't show text when it passes, so the gate's pass path has nothing to add. The "Affected user" field, its +25 signal and manager approval for on-behalf requests are Phase 2 (B3). | Passed (A: "Verifying" line, verified account named) |
| 2 | Fixed | The gate re-checks proof against the tier; the verify write is conditional on the tier; reconcile reopens a verified check whose tier rose (D24, Q11). | Tests only (not reachable on the site in Phase 1) |
| 3 | Fixed | Deny writes the check first (status, tier and floor in one statement), then the factor, then the ledger. Any denied factor means a denied check, for the gate and for sending another owner check. | Passed (C) |
| 4 | Fixed | **Assess now** in the panel, plus the hourly sweep (D31). | Run as R5 on 2.9.0: the trigger was always faster, so the assessing state was never seen and Assess now has not run on the site; unit tests cover it |
| 5 | Fixed | Reconcile derives and repairs everything that follows from the stored rows, after every action, on every panel load and hourly (D25). | Tests only (repairs); normal paths passed in A, C, D |
| 6 | Fixed | An unreadable check row is a storage failure; an unknown status blocks with `check_unknown`. | Tests only |
| 7 | Fixed | The orphaned request's key goes into `owner_check.failed`, it gets an internal note and is cancelled. Every confirmation request is closed by the app when its owner check finishes (D31). | Passed for closing (A, C, D); the orphan path is tests only |
| 8 | Fixed | The subject comes from the created event, else from the changelog; its source is stored and shown (D27). | Tests only |
| 9 | Fixed | The owner response window, default 30 minutes, and **Cancel this owner check** (D26, Q12). | Passed (E2, N); E skipped |
| 10 | Fixed | The entry names who changed the reporter, and the original request gets +30 (D29). **Duplicate entries fixed in 1.1.1:** one reporter edit arrived as three changelogs, two handled at once; the entry is now keyed on the new reporter, and closing is claimed first (DECISIONS.md, Phase 1.1.1). | Passed (O), with duplicate entries: fixed in 1.1.1, re-test pending |
| 11 | Fixed | Page numbers in jobs and once-only page records (D30). | Tests only |
| 12 | Fixed | `savePolicy` rebuilds ids from Jira and refuses a visible confirmation type. | Passed for a normal save (setup P1-S4, H); the refusals are tests only |
| 13 | Fixed | 5 tries with a random wait (D28, amended in 1.1.1), and a WARN with the event id when it gives up. A busier chain may still need a different design in Phase 4; to be measured. | Tests only |
| 14 | Fixed | Head anchor in KVS, and verification that resumes where it stopped (D28). | Passed (J) |
| 15 | Fixed | `tests/forge/` covers the validator, the owner-check flow and the triggers and backfill, with the Forge modules mocked. A fake SQL engine was not needed: the SQL statements are covered through their callers' mocks, not run. | Not applicable |
| 16 | Fixed | Each policy version is claimed once with `FAIL_IF_EXISTS` (D30). | Tests only |
| 17 | Fixed | Every ledger id is deterministic except `verify.self_refused`, where each attempt is its own event. | Tests only |
| 18 | Fixed | The slot is released when the factor can't be written. | Tests only |
| 19 | Fixed | Logged Jira errors keep the status, field names and a message count, never message text. | Tests only |
| 20 | **Partly fixed** | Withdraw follows D23. Storing reasons as a hash with purgeable text is Phase 2, with the `actor_ref` change to the ledger (B2). | Passed (K) |
| 21 | Fixed | The policy is read first and its mode applies. | Tests only |
| 22 | Fixed | The new type is stored; the unclassified exception is recorded (DECISIONS.md, Phase 1.1 smaller decision 9); polling backs off to 15 s after a minute; confirmation requests are closed; PLAN.md's data model now says account id. | Passed for closing (A); the rest is tests only |

## Summary

| # | Severity | Finding | Where |
| --- | --- | --- | --- |
| 1 | Critical | The owner check proves the caller controls the reporter's account, not the account being reset | `src/forge/assess.ts:165`, `src/ui/agent-panel.tsx` |
| 2 | High | The gate trusts `status = 'verified'` and never re-checks proof against the tier | `src/core/gate.ts:72-75`, `src/forge/ownerCheck.ts:362-363`, `src/forge/sql/records.ts:251-266` |
| 3 | High | "This wasn't me" can be half-applied; after that, another owner check can be sent | `src/forge/ownerCheck.ts:605-611`, `src/core/ownerCheck.ts:34-46` |
| 4 | High | A lost or failed scoring job leaves a mapped request "still assessing" for good, with no repair path | `src/forge/events.ts:28-48`, `src/forge/lifecycle.ts:25-34` |
| 5 | High | Multi-step changes have no recovery: a ledger failure after a state change loses the entry, and for a lockout the +20 and the re-tier as well | `src/forge/ownerCheck.ts:173-179, 202-244, 324-330, 337-344` |
| 6 | Medium | An unreadable or unknown check row is treated as "no check", and an unknown status crashes the gate | `src/forge/validators.ts:45-47`, `src/core/gate.ts:71-123` |
| 7 | Medium | A confirmation request can be left orphaned in Jira, and its key isn't in the ledger | `src/forge/ownerCheck.ts:148-171` |
| 8 | Medium | The subject can be the current reporter, not the reporter at creation | `src/forge/assess.ts:165`, `src/forge/events.ts:63-65` |
| 9 | Medium | An owner check that nobody answers never ends, so the second owner check can't be sent | `src/core/portal.ts:28-48`, `src/core/ownerCheck.ts:35-37` |
| 10 | Medium | A reporter change on a confirmation request is ledgered without the actor and doesn't raise risk | `src/forge/assess.ts:263-287`, `src/forge/events.ts:50-66` |
| 11 | Medium | The backfill isn't safe against duplicate delivery of its queue event | `src/forge/events.ts:150-216` |
| 12 | Medium | `savePolicy` trusts ids and hidden-ness sent by the browser | `src/forge/resolvers/admin.ts:135-141`, `src/core/policy.ts:93-107` |
| 13 | Medium | The ledger's append contention handling is thin for a single global chain | `src/core/ledger.ts:161-175` |
| 14 | Medium | Chain verification can't see a truncated tail, and a capped run never gets further | `src/forge/resolvers/admin.ts:189-217`, `src/core/ledger.ts:104-140` |
| 15 | Medium | The Forge layer has no tests, and some D10/D14 rows are only tested in the pure core | `tests/` |
| 16 | Low | Concurrent policy saves can lose a version's ledger entry | `src/forge/resolvers/admin.ts:137-161` |
| 17 | Low | Some ledger event ids are random, so a retried producer writes duplicates | `src/forge/assess.ts:133`, `src/forge/ownerCheck.ts:78, 163, 173, 324` |
| 18 | Low | A failed start can leak an owner-check slot | `src/forge/ownerCheck.ts:125-145` |
| 19 | Low | Jira error text can carry display names into logs, the panel and the ledger | `src/core/util.ts:41-55`, `src/forge/ownerCheck.ts:159-170` |
| 20 | Low | Withdraw has no D23 guard, and the withdraw reason is free text kept forever | `src/forge/ownerCheck.ts:389-433` |
| 21 | Low | The validator fails closed as enforce when the issue id is missing, even in monitor mode | `src/forge/validators.ts:73-76` |
| 22 | Low | Small data and cost issues | various |

---

## Critical

### 1. The owner check proves the caller controls the reporter's account, not the account being reset

**Where.**
- `src/forge/assess.ts:165` sets the subject to the reporter.
- `src/core/risk.ts:133` stubs the "Affected user" signal.
- `src/ui/agent-panel.tsx` never shows who the subject is. The only `User` components are the factor's sender (line 133) and the ledger actor (line 171).

**What.** The subject is always the reporter. The account to be reset is named only in the request's free text. PLAN.md §1 says an "Affected user" field overrides the reporter, and PLAN.md §2 says "A request for someone else always needs manager approval". Neither exists in Phase 1.

**Scenario (enforce mode).**
1. An attacker emails the help desk from a new address: "This is Olivia, I'm locked out, please reset my MFA."
2. JSM creates a customer account for that address, and it becomes the reporter.
3. The score is 15 (email), so the tier is Low and one factor is enough.
4. The agent sends an owner check. It goes to the attacker's own account. The attacker confirms in their help center and reads the code.
5. The check is verified, Resolve passes, and the agent resets Olivia's MFA because the text says "Olivia".

The same works through the portal with any customer account the attacker can sign in to.

**Why it matters.** This is the core promise of the product. The control verifies a real account, just not necessarily the right one, and the agent panel never says which account was verified.

**Proposed fix.**
1. **Now, at no cost:**
   - Show the subject on the agent panel with the `User` component: "Verifying: <name>. Reset only this account."
   - Add the same words to the success message and the gate's pass path.
2. **Phase 2:**
   - Add a required "Affected user" (user picker) field to every mapped request type. The setup wizard checks for it.
   - The subject is the affected user.
   - Affected user ≠ reporter scores +points and always requires manager approval (PLAN.md §2).
   - The recommended Automation reset rule must take the account id from Countersign's check (the subject), never from free text.
3. **Later:** a "customer account created in the last N days" signal, and email-domain checks against the directory.

---

## High

### 2. The gate trusts `status = 'verified'` and never re-checks proof against the tier

**Where.**
- `src/core/gate.ts:72-75`: the verified-gate passes on status alone.
- `src/forge/validators.ts:45-47`: `passedTypes` is read but used only for the message.
- `src/forge/ownerCheck.ts:362-363`: proof is judged against the tier read at the start of `submitCode`.
- `src/forge/sql/records.ts:251-266`: `setCheckStatus` is not conditional on the tier.

**What.** D14's first row says a finished check is decided by "proof against tier". The code checks only the status. In Phase 1 nothing can raise the tier between the read in `submitCode` and the update:
- a lockout changes the same factor, so the conditional write stops it;
- a denial changes the status.

So nothing exploits this today. Phase 2 and 3 add more ways to raise the tier: cue reader re-scoring, campaign lockdown, manager rejection and new signals. Then a check could be verified at a tier it no longer has.

**Proposed fix.**
- **Gate:** for `verified`, require `proofStatus(check.tier, passedTypes).met` as well. The data is already in the one SQL row, so this adds no extra read. If proof no longer meets the tier, block with "Proof no longer meets this request's tier".
- **Write:** `UPDATE checks SET status='verified' WHERE id=? AND status='open' AND tier=?`.
- **Test:** add "verified status with insufficient proof blocks" to `tests/core/gate.test.ts`.
- **Your decision:** should a verified check whose tier later rises be blocked again? I propose yes, with that message. It is one of the questions in the Phase 2 plan.

### 3. "This wasn't me" can be half-applied; after that, another owner check can be sent

**Where.** `src/forge/ownerCheck.ts:605-611` and `src/core/ownerCheck.ts:34-46`.

**What.** `denyAsOwner` makes four separate writes:
1. Factor → denied.
2. Check → denied. The result of this write is ignored.
3. The score with the Critical floor.
4. The ledger entry.

There are no transactions. If the function dies or errors after step 1, the factor is denied but the check is still `open` at its old tier.

`canStartOwnerCheck` ignores denied factors: it only looks for active, passed and the count. So the agent can send the second owner check, which is what an impersonator wants. PLAN.md says "This wasn't me stops everything".

**Proposed fix.**
1. Write the check first: `setCheckStatus(open → denied)` together with the floor in one `UPDATE checks SET status='denied', tier='critical', tier_floor='critical' WHERE id=? AND status='open'`. Then finish the factor. If the factor write fails, the check is already denied, which is the safe half.
2. In core, a denied factor makes the check denied. `canStartOwnerCheck` refuses when any factor is `denied`, and the gate's storage read treats a denied factor as a denied check. Add tests for both.
3. See finding 5 for the general repair step.

### 4. A lost or failed scoring job leaves a mapped request "still assessing" for good

**Where.**
- `src/forge/events.ts:28-48`: the trigger pushes once, and nothing retries the push.
- `src/forge/events.ts:71-90`: the consumer retries, but only as many times as the platform allows.
- `src/forge/lifecycle.ts:25-34`: the hourly job only restarts a stale backfill.

**What.** If the created-event push fails, or the request consumer runs out of retries, nothing writes a classification or a check. Two causes for the consumer: Jira is down for longer than the retries last, or the request was moved and `getRequestInfo` returns 404. Then:
- The validator's lookup says "mapped", so it blocks with "still assessing", in enforce mode, indefinitely.
- The agent panel shows "assessing" and polls for 10 minutes.
- The only ways out are an admin re-saving the mapping (which starts a backfill) or removing the validator.

Failing closed is the right direction. A permanent dead end is not.

**Proposed fix.**
- An **"Assess now"** button in the agent panel's assessing state. It calls `assessRequest` from the agent resolver: resolvers may write SQL, the validator still doesn't. Guard it with TRANSITION_ISSUES. It is idempotent, so a double click is harmless.
- An **hourly sweep:** a small JQL over covered projects for open requests created in the last 7 days. Assess any with no classification, using the backfill code path with `reason: 'sweep'`.
- Check whether `@forge/events` supports retry options on the trigger side, and record the answer in DECISIONS.md.

### 5. Multi-step changes have no recovery

**Where.** `src/forge/ownerCheck.ts`:

| Lines | Function |
| --- | --- |
| 173-179 | `owner_check.sent` |
| 202-244 | `applyLockout` |
| 324-330 | `code.wrong` |
| 337-344 | Lockout entry |
| 353-371 | Pass, then verify |
| 408-427 | Withdraw |

Also `src/forge/sql/ledger.ts:104-125` (`writeLedger` throws).

**What.** Each action commits its state change first, then writes the ledger, then applies the derived effects. Without transactions, any failure partway leaves a gap that nothing repairs. Causes include append contention (finding 13), a SQL error, or the function timing out.

**Examples.**
- **A wrong code** is recorded and the attempt used, but `code.wrong` is missing from the ledger. That breaks the project rule "every state change writes a hash-chained ledger entry".
- **A lockout** with the factor locked but no `factor.locked` entry, no +20 signal, no re-tier and, on the second lockout, no `check.locked`. Another submit returns "closed", so nothing re-runs the effects. The gate still blocks (the check is open), so this fails closed. But the record and the tier are wrong, and D17's red "Check locked" state never appears.
- **A passed factor without `check.verified`.** If the ledger write after `recordCodeOutcome` fails, the function stops before setting the status. The request stays blocked and the code can't be re-entered ("already used").

**Proposed fix.** Make the derived effects a pure function of the stored rows, and re-apply them idempotently.
- `src/core/reconcile.ts`: from the check and its factors, return the expected effects:
  - one `lockout_N` signal per locked owner factor;
  - `locked` when there are two lockouts;
  - `denied` when any factor is denied;
  - `verified` when proof is met;
  - the ledger events each of these implies, with deterministic ids.
- `reconcileCheck(checkId)` in the Forge layer applies them. Signals use INSERT IGNORE, statuses use conditional UPDATEs, and the ledger dedupes on event id. Run it:
  - at the end of every agent and portal action, even after an error;
  - on every `getPanel`;
  - from an hourly sweep of open checks.
- Give every ledger event a deterministic id (finding 17), so re-applying never duplicates. For example `code.wrong:{factorId}:{attempts}` and `owner_check.sent:{factorId}`.
- Unit-test `reconcile` for every partial state above.

---

## Medium

### 6. An unreadable or unknown check row is treated as "no check", and an unknown status crashes the gate

**Where.** `src/forge/validators.ts:45-47`, `src/forge/sql/records.ts:143-144` and `src/core/gate.ts:71-123`.

**What.**
- `readStorage` keeps the check only if `checkId && status && tier`. An invalid tier string becomes `null` in `readGateRow`, so the check is dropped.
  - The gate then falls back to the classification: "unmapped" passes, "mapped" blocks.
  - So an admin-unmapped type with a corrupted check row passes. `toCheck` handles the same bad tier more safely: it reads it as `critical`.
- `fromCheck` has no `default` branch. A status this build doesn't know returns `undefined`, and `verdict.pass` throws.
  - Phase 2 will add statuses (for example `overridden` for break-glass). During a deploy, old and new code can briefly overlap.

**Proposed fix.**
- A check row that exists but can't be read becomes `{ ok: false }` (storage failed), never "no check".
- Add a `default:` to both switches in `fromCheck` that blocks with reason `check_unknown`.
- Add tests for both.

### 7. A confirmation request can be left orphaned in Jira

**Where.** `src/forge/ownerCheck.ts:148-171`.

**What.** If raising the request succeeds but either later step fails, the catch voids the factor and frees the slot. The steps are `setFactorConfirmationIssue` and `setConfirmationProperty`, for example a 403 on the property. Meanwhile, in Jira:
- the confirmation request exists and Olivia was notified about it;
- it has no property, so it shows no panel;
- it stays open in the queue.

The `owner_check.failed` ledger entry doesn't record its key.

**Proposed fix.**
- Keep `created` outside the try. On a later failure:
  - write the key into the ledger entry;
  - add an internal comment to the orphan;
  - try the Cancel transition as the app (the finished-gate passes it, because the type isn't mapped).
- Report "sent but couldn't be linked" separately from "couldn't be sent".

### 8. The subject can be the current reporter, not the reporter at creation

**Where.** `src/forge/assess.ts:165` (`input.reporterAtCreation ?? facts.reporterId`) and `src/forge/events.ts:63-65`, where updated jobs carry `reporterAtCreation: null`.

**What.** D3 says the subject is the reporter when the request was created. Only the issue-created job knows that reporter. Two paths use whoever the reporter is now:
- the backfill;
- an update that changes the request type from unmapped to mapped.

**Scenario.**
1. A "Get IT help" request is created.
2. Its reporter is changed.
3. Its type is changed to "Reset password or MFA".
4. The check's subject is the new reporter, so the owner check goes to whoever was chosen in step 2. A reporter change on an unmapped request is not tracked or scored.

**Proposed fix.**
- When `reporterAtCreation` is null, read the original reporter from the issue changelog (the first `reporter` change's `from`, else the current reporter).
- Add a "reporter changed after creation" signal (+points, with the reason).
- Record the source in the ledger: `subjectSource: 'created_event' | 'changelog' | 'current'`.

### 9. An owner check that nobody answers never ends

**Where.** `src/core/portal.ts:28-48`, `src/core/ownerCheck.ts:35-37` and `src/forge/ownerCheck.ts:472-483`.

**What.**
- A factor in `awaiting_owner` has no expiry.
- A factor in `code_issued` becomes `expired` only when the owner views the panel, or the agent enters a code after the third code expired.

So if the owner never responds, `canStartOwnerCheck` keeps answering "already waiting" and the second owner check can never be sent. The agent's only option is to withdraw, which ends the request.

**Proposed fix (needs your decision on the times).**
- A response window for `awaiting_owner`, for example 30 minutes, applied lazily like code expiry. Ledger `factor.expired` with the reason "no response".
- An agent action **"Cancel this owner check"** that voids it with a reason. It still counts as one of the two.
- Test both in core.

### 10. A reporter change on a confirmation request is ledgered without the actor

**Where.** `src/forge/assess.ts:263-287` and `src/forge/events.ts:50-66`.

**What.**
- D21's `factor.voided` entry has `actorAccountId: null`. Yet the issue-updated event says who made the change (`atlassianId`).
- Someone pointing a confirmation request at a different account is the most interesting fact in the record, and it is lost.
- The change also doesn't raise the original check's risk.

**Proposed fix.**
- Carry the event's actor in the `RequestJob` and write it to the ledger.
- Add a `confirmation_tampered` signal (+points, re-tier) to the parent check.
- Mark it as an event type the campaign radar counts.

### 11. The backfill isn't safe against duplicate delivery of its queue event

**Where.** `src/forge/events.ts:150-216`.

**What.** Async events are delivered at least once. Two copies of one backfill job both read the same state, process the same page, write `pages + 1` and push the next page. That gives two chains, which then interleave on one KVS key and can skip pages. A skipped request is left without a classification, which then hits finding 4.

**Proposed fix.**
- Put the expected `page` (or the page token) in the job body.
- The consumer drops a job whose page doesn't match the state.
- Write the state with a compare-and-set: a KVS transaction with a condition, if `@forge/kvs` offers one (check the docs and record the page in DECISIONS.md), or a one-row SQL table with `UPDATE ... WHERE pages = ?`.

### 12. `savePolicy` trusts ids and hidden-ness sent by the browser

**Where.** `src/forge/resolvers/admin.ts:135-141` and `src/core/policy.ts:93-107`.

**What.** The admin-page payload supplies each mapping's `serviceDeskId` and `projectId`, and the confirmation type's ids. The server validates their shape but never checks them against Jira. D1 requires the confirmation type to be hidden, and that is checked only in the browser (the select offers hidden types only). The caller must be an admin, so this isn't an escalation. It is still a rule enforced only in the UI.

**Proposed fix.** In `savePolicy`:
1. Re-read the service desks and request types.
2. Rebuild every id from Jira.
3. Refuse unknown types.
4. Refuse a confirmation type that has portal groups.

### 13. The ledger's append contention handling is thin

**Where.** `src/core/ledger.ts:161-175`.

**What.** One global chain. Every writer reads the head and races for `seq + 1`:
- the backfill (up to 50 sequential appends a page, plus progress);
- gate events;
- every resolver.

There are five tries with no backoff. Under a burst, appends fail, and through finding 5 they leave gaps.

**Proposed fix.**
- Jittered backoff (for example 20 to 200 ms) and up to about 10 tries.
- For scale: per-check chains plus a small global chain of check heads. That's a design change, so record it as a decision if wanted.

### 14. Chain verification can't see a truncated tail, and a capped run never gets further

**Where.** `src/forge/resolvers/admin.ts:189-217` and `src/core/ledger.ts:104-140`.

**What.**
- Deleting the last N rows leaves a valid chain. D16 and PLAN.md say the chain detects "deleted rows", which is true only for rows in the middle.
- When the 20-second budget runs out, the message says "run again to continue". Each run starts again from seq 0, so a large ledger never verifies completely.
- The gate decides from the `checks` table, not from the ledger. The ledger is evidence, not the source of truth. That's fine, but it should be said plainly.

**Proposed fix.**
- Store the latest head (`seq`, `hash`) in KVS after each append, a cheap partial anchor. Verification checks that the chain reaches it.
- Persist a verified checkpoint, so verification resumes from it.
- Correct the wording in D16 and PLAN.md: interior deletions and edits are detected, tail truncation only against the stored head.

### 15. The Forge layer has no tests, and some D10/D14 rows are only tested in the pure core

**Where.** `tests/` covers only `src/core`.

**Missing.**
- **`validators.ts`:**
  - Policy unreadable → enforce mode → block, even if the site is in monitor mode.
  - The issue id is missing.
  - A gate-event push failure leaves the decision unchanged.
- **`ownerCheck.ts`:**
  - D23's ledger write on refusal.
  - The lockout sequence (first and second).
  - Deny ordering (finding 3).
  - The failed-start rollback.
- **`assess.ts`:** every `classifyAction` branch end to end, including `keep_after_type_change` creating a check.
- **`events.ts`:** changelog detection (reporter, request type by field id or by name).
- **The D14 table:**
  - "A finished check → proof against tier". This can't be tested today, because the code doesn't check it (finding 2).
  - "Storage read fails, monitor → pass" at the validator layer, where mode selection happens.

**Proposed fix.** Add `tests/forge/` with `vi.mock` for `@forge/sql`, `@forge/kvs`, `@forge/api` and `@forge/events`. Use a small in-memory SQL fake for the checks, factors and ledger statements, or move more of the orchestration into `src/core` (finding 5's `reconcile` is a start).

---

## Low

### 16. Concurrent policy saves can lose a version's ledger entry

`src/forge/resolvers/admin.ts:137-161`.
- **What:** two admins saving at once both compute `version = current + 1`. Both write KVS (the last one wins), and the second `policy.changed:{version}` is treated as "already recorded". The live policy may be the one without a ledger entry.
- **Fix:** a conditional KVS write on the version, or keep the policy versions in SQL with a unique version.

### 17. Some ledger event ids are random

`src/forge/assess.ts:133` (`request_type.changed`), and `src/forge/ownerCheck.ts` at line 78 (`verify.self_refused`), 163 (`owner_check.failed`), 173 (`owner_check.sent`) and 324 (`code.wrong`).
- **What:** a retried queue job duplicates `request_type.changed`. The resolver ones matter for finding 5's repair.
- **Fix:** deterministic ids, for example:
  - `request_type.changed:{issueId}:{fromType}:{toType}`
  - `owner_check.sent:{factorId}`
  - `code.wrong:{factorId}:{attempts}`

### 18. A failed start can leak an owner-check slot

`src/forge/ownerCheck.ts:125-145`.
- **What:** if `insertFactor` throws after `claimOwnerCheckSlot`, the slot is used, no factor exists and nothing is ledgered.
- **Fix:** wrap the insert so it releases the slot, or derive the count from the factors table instead of a counter (`COUNT(*) WHERE type='owner_check' AND status <> 'void'`).

### 19. Jira error text can carry display names

`src/core/util.ts:41-55` and `src/forge/ownerCheck.ts:159-170`.
- **What:** `redactPersonalData` removes account ids and emails, not names. Jira messages such as "User 'Olivia Owner' ..." would reach `forge logs`, the agent's error message and the ledger's `reason`.
- **Fix:** log only the HTTP status and Jira's error keys. Ledger a fixed reason code. Show the agent a generic message plus the status.

### 20. Withdraw has no D23 guard, and the withdraw reason is free text kept forever

`src/forge/ownerCheck.ts:389-433`.
- **What:**
  - The subject (as an agent) can withdraw their own check. Withdraw only allows Cancel, so it doesn't open the gate, but D23's spirit ("nobody acts on their own request") suggests refusing it.
  - The reason can contain personal data and is written to an immutable chain, which conflicts with PLAN.md's purge on account closure.
- **Fix:**
  - Apply `canActAsVerifier`.
  - Decide whether reasons are stored in the ledger as a hash, with the text kept in a purgeable column.

### 21. The validator fails closed as enforce when the issue id is missing

`src/forge/validators.ts:73-76`.
- **What:** with no issue id, the mode is never read, so a monitor-mode site blocks.
- **Fix:** read the policy first and use its mode. Still block (storage failed) in enforce.

### 22. Small data and cost issues

- **`src/forge/assess.ts:163`:** after an unmapped-to-mapped change, the check stores the old request type id. It should be the new one, the one that made it sensitive.
- **`src/forge/assess.ts:76-100`:** inserting an unmapped classification writes no ledger entry. That's reasonable for volume, but it isn't in DECISIONS.md as an exception to "every state change writes a ledger entry". Record it.
- **`src/ui/agent-panel.tsx:441-449`:** polling every 5 s for up to 10 minutes is up to 120 resolver calls per open panel. In the assessing state each one also calls `getRequestInfo` (`src/forge/resolvers/agent.ts:65`). Consider backing off to 15 s after the first minute.
- **Confirmation requests stay open** in Jira after pass, deny or void. Resolve or cancel them as the app when the factor finishes, which also keeps queues clean (wizard step 3).
- **PLAN.md's data model** says the checks index is on a "subject hash". The build stores and indexes the raw account id. Account ids aren't secret, but PLAN.md and the schema should agree.

---

## Checked and found sound

- **Codes:**
  - `crypto.randomInt`, 6 digits, HMAC bound to check, factor and subject, `timingSafeEqual` on equal-length buffers.
  - Attempts carry over across reissued codes, so there are at most 6 guesses per request (3 per factor, 2 owner checks).
  - Wrong guesses need a code that the real owner chose to issue.
  - The code is never stored, logged or put in a Jira field. It is returned only to the subject's portal session.
- **Concurrency on codes:** `recordCodeOutcome` is conditional on status, attempts and the code hash, so two simultaneous submissions can't both pass or share an attempt. Reissue is conditional on `codes_issued`, and the slot claim on `owner_checks_sent`.
- **Identity from context:** every resolver takes the issue, request and viewer from the server-side context, never the payload. The portal and agent resolvers are separate functions.
- **D23** is enforced on the server for start and submit, and the refusal is ledgered.
- **Admin functions** all check global ADMINISTER as the user. Agent actions check TRANSITION_ISSUES as the user.
- **The validator** never writes SQL. It reads KVS and one SQL statement, makes the one request-type lookup only when storage has neither a classification nor a check, and pushes one event.
- **The ledger:** canonical JSON rejects non-integers and undefined, retries re-read the head, and the event-id unique key makes producers idempotent. Tampered field, actor, hash, deleted row, swapped rows and wrong genesis are all tested.
- **Logs** carry issue ids, check ids and run ids only. `describeError` redacts account ids and emails (see finding 19 for names).
- **The code key** is read inside the handler, never logged, shown only as Set or Missing, and fails closed when missing.
- **No scope or egress changes.** Every API call is to Jira or JSM.
