# Step 6: the impersonation response (plan, 14 Dec; approved and built)
PLAN.md must: "Impersonation response: flag, security request, red panel, hashed number remembered." PLAN.md section 3: the request is flagged and raised in priority with an internal note, a security request is opened, the agent panel turns red, and the caller's number is remembered as a keyed hash.

**Scopes and versions.** No new scope or egress. New: one queue consumer (`impersonation`), migration **v008** (`caller_numbers`). Minor version: deploy, then **Run upgrade now**. The dashboard migration in PHASE3-PLAN moves to v009.

## 1. Triggers
The response runs once per check, whenever the check becomes **denied**, whatever denied it:
- `owner.denied` ("This wasn't me"), `manager.rejected` (STEP4 Q6), `callback.denied` (D55 decision 9);
- **new:** an agent's **Report impersonation** (panel button now, Rovo `report-impersonation` action in Phase 3; both call one server function).

The deny paths stay as they are. After each, the caller enqueues `{checkId}` on the `impersonation` queue (fire and forget; the click stays fast). The hourly sweep also enqueues every denied check whose `impersonation.done:{checkId}` entry is missing, up to 3 tries per check, so a lost job is repaired (D25 style). Locked checks (D17) and withdrawn checks don't trigger it.

## 2. Report impersonation (agent)
- Panel button on any open check (pending or verified, request not done), with a reason of 5 to 500 characters. It denies the check (tier Critical, as the other denials), writes `impersonation.reported:{checkId}`, then enqueues the response. On a verified check it reopens the gate: risk only rises (D24).
- Who may: anyone who can transition the request, including the manager on file and the subject's own agent account. It only adds risk, so D23 and D34 don't apply.
- The reason goes only into the internal note on the request. The ledger keeps its length, never the text (it may hold names).
- Refusals: request done ("This request is already completed."), check already denied ("This request is already reported as a possible impersonation."), withdrawn (existing text), reason length.

## 3. The response (consumer, as the app; each step idempotent and ledgered)
Each step has a deterministic ledger id and is skipped if that id exists. A failed step logs status only, ledgers `impersonation.step_failed:{checkId}:{step}:{try}` and is retried by the sweep.
1. **Flag:** label `countersign-impersonation` (`addIssueLabel`, already used by D51).
2. **Priority:** set to the highest priority allowed on the request (read from editmeta's `priority.allowedValues`, first entry). If priority isn't editable there, the step is recorded as `not_available`, not as a failure.
3. **Internal note** on the request (never public): "Countersign: [who] said this request wasn't asked for ([how]). It can't be completed; cancel it. Security has been told: [SEC-n]." Plus the reporting agent's reason, for agent reports.
4. **Security request:** a Jira issue, created as the app (`POST /rest/api/3/issue`) in the project and issue type set on the admin page (new **Security destination** setting; optional). Summary "Countersign: possible impersonation on ITH-n". Description: request link, how it was reported, tier, time, ledger seq. **No names, emails or numbers.** Before creating, a JQL search for the label `countersign-sec-{checkId8}` makes the create exactly-once across retries. Then a "Relates" link to the request (best effort). With no destination set: step recorded as `not_configured`, and the panel and note say so.
5. **Remember the number:** every caller number recorded on this check (section 4) is now "seen on a denied check". Nothing extra is stored: the query joins `caller_numbers` to denied checks.
6. `impersonation.done:{checkId}` with each step's outcome (`done`, `not_available`, `not_configured`, `failed`).

## 4. The caller's number (v008)
- **Panel field** "Number the caller gave" (optional, open checks only), with the existing phone format hint. Stored as `hashPhone(phone hash key, e164)`, the same key as the directory (D37), so it can be compared with the number on file. Table `caller_numbers(id, check_id, number_hash, recorded_by_ref, created_at_ms)`, indexes on `check_id` and `number_hash`. The number itself is never stored, logged or ledgered (`caller_number.recorded:{checkId}:{ms}`, data `{}`).
- **Signals** (re-scored at entry with `raiseSignal` and `check.rescored`; signals only rise):
  - `contact_mismatch` **+20**: "The number the caller gave isn't the number on file" (only when the subject has a number on file).
  - `number_impersonation` **+40**: "The number the caller gave was used in a reported impersonation" (its hash is on another check that is denied). Names no request.
- This also gives the Phase 3 radar its R2 input (the same hash on 2+ subjects).

## 5. Panel and admin page
- **Red banner** (exists) gains a **Response** list: Flagged; Priority raised (or "Priority can't be changed on this request"); Internal note added; Security request SEC-n (link), or "No security project is set on the Countersign admin page"; Caller's number remembered (or "No number recorded"). "Response in progress" until `impersonation.done`.
- **Admin page:** Security destination: project and issue type pickers (asUser listing, like the mappings), with "None".
- Ledger labels for every new event in `core/ledgerText.ts`.

## 6. Tests and mutation checks
Unit tests: trigger for each denial kind; enqueue after each path; sweep re-enqueue and the 3-try cap; each step idempotent; security create exactly-once with a failed ledger write between create and record; `not_configured` and `not_available`; report on verified (gate reopens), done, denied, withdrawn; no reason text in the ledger; no digits in any ledger data (`\d{3,}` test); both signals; signal not counting the check's own number.
Mutation checks: response not triggered by manager reject; by callback; report not denying; security issue created twice; reason ledgered; number stored in clear; impersonation signal matching a non-denied check.

## 7. Site scripts (TESTING.md, I-1 to I-8; Olivia read only, Max as the subject for anything that writes)
Setup: create a company-managed Jira project **SEC** (any issue type), set it as the Security destination. I-1 "This wasn't me" (Olivia): label, priority, note, SEC issue linked, panel Response list. I-2 manager Reject. I-3 callback "didn't ask". I-4 agent Report impersonation on a verified check: the gate blocks again. I-5 no destination set: `not_configured` shown. I-6 caller number: record 555-0177 on a Max request, mismatch +20; report it; a new Max request with the same number: +40. I-7 sweep repair (optional). I-8 clean logs.

## 8. Decisions for you (recommendations in bold)
1. Security request as a **Jira issue in an admin-chosen project, created as the app**, rather than a JSM request? (The app account's create permission in SEC is checked by I-1.) **Yes.**
2. Raise priority via editmeta, best effort, `not_available` when not editable? **Yes.**
3. Add the agent's **Report impersonation** button now, as the function the Rovo action will call? **Yes.**
4. Anyone who can work the request may report, the manager on file included; it only adds risk? **Yes.**
5. Run the full response in **Monitor** mode too (it blocks nothing; only the gate differs by mode)? **Yes.**
6. Caller number field and the two signals (+20 mismatch, +40 used in an impersonation) in this step? **Yes;** first to cut if time is short (then "number remembered" becomes a roadmap line).
7. Locked checks (D17) don't trigger the response? **Yes.**
8. Security issue text carries no personal data, only the request link? **Yes.**
