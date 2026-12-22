# Step 5: callback to the number on file (plan, 13 Dec; approved with changes and built the same day; see D55)
**Scopes and versions.** No new scope, permission, egress or module. Node crypto plus existing KVS and SQL.
**No migration** (v008 not needed): `factors.type` and `status` are VARCHAR(32) (v007), and `slot` and the unique index exist (v006). Deploy only: no major version and no Run upgrade. Record refuses until v007 has run (as send does).

## 1. Data
- **Factor row** `type='callback'`: `subject_account_id` = subject, `sent_by_account_id` = the recording agent, `slot` 1 or 2 (claimed by `uq_factors_check_type_slot`, so a double click gets one row), no confirmation request. Never active: written finished. Status `passed` (confirmed), `denied` (didn't ask) or **new `not_reached`** (uses a slot, never counts as proof). `FACTOR_STATUSES` gains it; the D54 width test covers it.
- **Reveal token (KVS, not the ledger):** `callback-reveal:{checkId}:{agentAccountId}` → `{numberTag, atMs}`, valid 1 hour from `atMs`, enforced in code; a KVS TTL only as cleanup, if the docs confirm it. `numberTag` = HMAC(phone hash key, `callback/{checkId}/{phone_hash}`) cut to 16 hex: it is per-check, so it can't be linked across checks. It lets Record prove this agent revealed **this** number.
- **Ledger** (ids deterministic except refusals and reveals; data never has digits, masks or names): `callback.number_revealed` `{checkId}:{ms}` data `{}` (actor = agent ref) · `callback.confirmed:{factorId}` `{factorId,type,slot,attested:['called_number_on_file','person_asked']}` · `callback.denied:{factorId}` `{factorId,type,previousTier,tier:'critical'}` · `callback.not_reached:{factorId}` `{factorId,type,slot}` · `callback.refused:{checkId}:{action}:{reason}:{ms}` `{action:'reveal'|'record',reason}` · `check.rescored:{checkId}:{signalKey}` (existing) · `verify.self_refused` (existing).
- **Signals** (`core/risk.ts`, scored at creation in `assess.ts`; re-checked at reveal and record with `raiseSignal` + `check.rescored`, like D42 at send; signals only rise): `number_recently_set` +30 (`phoneChangeSignal`, mirrors `managerChangeSignal`; NULL time = initial import, exempt) · `callback_not_on_file` +15 when the subject has a row without a number (unavailable with no row: D47 already scores that) · `callback_reused` +30 when the subject's `phone_hash` is on any other row (new `countOtherRowsWithPhoneHash` uses `idx_directory_phone_hash`), "Number on file is also on file for another person". **Deferred:** numbers callers give (campaign radar, cut).

## 2. Code, file by file
- `core/types.ts`: `'callback'` in FACTOR_TYPES; `not_reached`; `DeniedBy` + `'callback'`; `deniedByTypes` order owner > callback > manager.
- `core/callback.ts` (new, pure): `canRevealCallback`, `canRecordCallback`, `callbackSection` (unavailable_no_row, unavailable_no_number, viewer_is_manager, ready, confirmed, denied, retry, all_used), wording, `ATTESTED`. Slots via `nextApprovalSlot('callback', …)`, which becomes `nextSlot`.
- `core/proof.ts`: `'callback'` in AVAILABLE_FACTORS; the denied sentence by type; the panel passes per-check available types.
- `core/gate.ts`, `core/ownerCheck.ts` (`deniedMessage`), `core/ledgerText.ts` (labels below), `core/panelView.ts` (label "Callback"; statuses Confirmed / "Callback: didn't ask" / Not reached; controls for the section).
- `core/reconcile.ts`: a `callbackLedger` branch repairs the outcome entries; `callback.denied` maps to `check.denied`; the denied case repairs it.
- `forge/callbacks.ts`: `callbackAgentIds(checkId)` real: DISTINCT `sent_by_account_id` of callback rows, every outcome. It is still the one source for `approval.ts` (send, answer) and `resolvers/agent.ts`.
- `forge/sql/directory.ts`: `getPhoneEnc`, `countOtherRowsWithPhoneHash`. `forge/callback.ts` (new): `revealCallbackNumber`, `recordCallback` (guardVerifier → refuseIfRequestDone → v007 guard → rules → rescore → reveal token → insert slot → ledger; deny = factor `denied` then `denyCheck`, like Reject) inside `withReconcile`.
- `forge/approval.ts`: `customerRoleRefusalMessage(subject has a number)`. `resolvers/agent.ts`: `callbackPanel()` in PanelState; resolvers `revealCallbackNumber`, `recordCallback` `{outcome, attestations}`. The gate row needs nothing new.
- `ui/agent-panel.tsx`: Callback section (order already in `factorOrder`): "•••• 43", **Reveal number**, then the number (component state only, gone after Record or reload). Instruction: "Call the number shown here, never one the caller offers." Outcome radio, the two checkboxes for Confirmed, **Record**. Banner title by `deniedBy`. Components checked with the UI Kit MCP.

## 3. Refusals (exact text; reasons ledgered as `callback.refused`, except stale ones)
| reason | message |
|---|---|
| self | You can't verify your own request. Ask another agent. (existing, `verify.self_refused`) |
| no_row | Callback isn't available: this person isn't in the Countersign directory. |
| no_number | Callback isn't available: this person has no number in the Countersign directory. A Jira admin can add one on the Countersign admin page, under Directory. |
| is_manager | You are this person's manager on file, so another agent must make the callback. |
| is_approver | You were asked to approve this request as the manager, so another agent must make the callback. |
| passed | The callback has already been confirmed. |
| all_used | Both callback attempts for this request have been used (2 in total). |
| no_reveal | Reveal the number on file and call it before recording the outcome. |
| number_changed | The number on file changed after you revealed it. Reveal it again and call the new number. |
| attestation_missing | Tick both boxes to record a confirmed callback. If you can't, choose another outcome. |
| slot_taken | Someone else just recorded a callback on this request. Refresh and try again. |
| unreadable | The number on file can't be read. Ask a Jira admin to import this person's number again. |
A closed check gets the approval texts (verified, denied, locked, withdrawn); a missing key gets MISSING_KEY_MESSAGE. Manager rules are skipped on demo checks (D23-demo). Gate on a callback denial: "Countersign: the person said on a callback to their number on file that they didn't ask for ITH-x, so it can't be completed. Cancel it instead."
Proof: "Can't be verified: the person said on a callback to their number on file that they didn't ask for this. …"

## 4. Tests and mutation checks
Unit tests for every rule, label, signal and section state; reconcile (repair, deny, verify with a callback, D48 order); the gate row with a callback passed or denied; the SQLite factors width; "no digits in any ledger data" (`\d{3,}`).
Mutation checks (each must fail a test): subject rule; is_manager; is_approver; the approve-side `callbackAgentIds` (both send and answer); each attestation; reveal not ledgered; reveal not required; number_changed; deny not denying the check, or tier not Critical; callback counted as strong; D48 (fresh manager + fresh number → callback discounted); reused signal counting the subject's own row; not_on_file scoring without a row; slot limit; `not_reached` counted as proof.

## 5. TESTING.md scripts (agent alone; fictional names, 555-01xx numbers; deploy only, Ctrl+Shift+R)
**Never write Olivia's number or manager:** her manager is fresh until ~24 Dec, and a fresh number too would make D48 drop the callback in the journey 1 demo. Scripts that import, clear or change a number use **Max (+1 202 555 0178)** as the subject; C-2 to C-6 read Olivia's row only. Each script ends by restoring the rows it changed; the restore is itself "fresh" for 14 days (D41, by design).
- **C-1 No number.** Import Max with an empty phone; raise a request for him in the agent view. *Expected:* "Callback number not on file" +15; the no_number text; no Reveal button. Restore Max's number.
- **C-2 Reveal (Olivia, read only).** New request for Olivia. *Expected:* her masked number, the instruction text. Reveal twice: the full number; two "Number on file revealed" rows naming you, no digits; log `Callback number revealed check=…` only.
- **C-3 Refusals.** On a new request for Olivia select Record before Reveal: no_reveal text. Reveal, choose Confirmed, leave a box unticked: attestation text. *Expected:* neither adds a factor.
- **C-4 Confirmed.** Tick both, Record. *Expected:* factor "Callback / Confirmed"; "Callback confirmed" in the ledger; the request (Elevated: raised on her behalf) still says "still missing 1 more factor (passed: callback on file)"; Resolve blocked with that text.
- **C-5 Not reached ×2.** *Expected:* "1 of 2 callback attempts used", then the all_used text; the proof is unchanged.
- **C-6 Didn't ask.** *Expected:* red banner (callback wording); Critical; Resolve blocked with the callback gate text; Start owner check refused with the callback text; Cancel passes; one `gate.finished_passed`.
- **C-7 Separation.** CSV: you as Max's manager → on a request for Max, Reveal refused (is_manager), ledgered. Restore Max's row. Raise one with yourself as reporter (your row has a number) → the D23 text.
- **C-8 Fresh and reused.** Change Max's number; new request for Max: "Number on file set in the last 24 hours" +30, and the callback is still offered. Put Max's new number on your own row; new request for Max: the reused signal +30. Restore both rows.
- **C-9 Number changed mid-call.** On a request for Max, Reveal, import a new number for Max, Record: number_changed text. Restore Max's number.
- **C-10 Clean logs.** No digits, masks, emails, names or account ids.

**Known limits.** A number changed after a Confirmed callback leaves it passed. A restore after a test counts as fresh for 14 days (D41, by design).

## 6. Decisions (13 Dec: recommendations 1 to 10 accepted)
1. D41 isn't scored in code; build it now, at creation and re-checked at reveal/record? **Yes.**
2. `callback_not_on_file` only for a row without a number (no double count with D47)? **Yes.**
3. Reused number: +30 for any other row with the same hash, shared desk lines included? **Yes;** never name the other person.
4. A reveal (this agent, this check, same number, within 1 hour) required for all three outcomes? **Yes.**
5. The manager on file (and any approver of this check) may not reveal or record? **Yes,** or they could no longer approve.
6. `callbackAgentIds` from every outcome, not only Confirmed? **Yes** (conservative).
7. "Didn't ask" needs no checkbox, like "This wasn't me"? **Yes.**
8. A number changed after a Confirmed callback: the factor stays passed (as for approvals)? **Yes;** listed as a known limit.
9. Step 6 adds `callback.denied` to its triggers? **Yes.**
10. No cap on reveals (each is ledgered)? **Yes.**
