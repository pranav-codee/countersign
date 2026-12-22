# Part B step 4: "Caller can't sign in" and manager approval (plan)

Written 8 Dec. **Status (9 Dec, later): build-order steps 1 to 5 (section 9) are built, tested and deployed in 3.0.0, with the D52 scopes. P8 ended in outcome B; P8b ran on 3.0.0 and ended in B2, handled by D53. Option (iii) is dropped, and the "Check managers" flag is deferred. The [P8] build (D53) and removing the probe code were unblocked on 9 Dec (DECISIONS.md open item 19 resolved: Outgoing Mail had been disabled). Both were built on 9 Dec (later), not yet deployed: the send adds the manager as a customer of the confirmation desk, then raises; the refusal has its own message; probes P8 and P8b are removed (DECISIONS.md, "D53 built"). Site scripts: TESTING.md S4-7 to S4-15.** Your answers to Q1 to Q6 and the choices made while building are in DECISIONS.md, 8 Dec; the P8 result and D52 are in DECISIONS.md, 9 Dec; the P8b result and D53 are in DECISIONS.md, 9 Dec (later).

- Priority: must have, by 12 Dec. It ships with step 5 (the callback) in one deploy, as you decided on 7 Dec.
- Step 5 has its own plan. This one lists only what the two steps share: the D41 column, the rule that the manager and the callback agent must be different people, and the order of the panel.
- Decisions it builds on:
  - D1: confirmation requests are raised as the app, on the hidden type.
  - D3: the viewer is compared with the person the factor was raised for.
  - D4: the display condition.
  - D23 and D23-demo: nobody verifies their own request.
  - D25: reconcile.
  - D26: the response window.
  - D29: a reporter change.
  - D33 to D35: "Caller can't sign in" and manager approval.
  - D39: people refs.
  - D40: per-person directory ledgering.
  - D41: a fresh number on file.

---

## 1. What depends on P8

P8 (run on 9 Dec, TESTING.md P8-0 to P8-6; result B) decides one thing: whether the app can raise a confirmation request **for a manager**, whatever kind of account the manager has.

**Everything else in this plan does not depend on P8:** the directory work, "Caller can't sign in", the approval factor, the panel, reconcile and the tests. The build order in section 9 starts with those, so a P8 surprise costs at most the one branch below.

**Marked in this plan:** every part that depends on P8 carries **[P8]**.

| P8 result | What step 4 does | Scope and version | Extra work |
| --- | --- | --- | --- |
| **A.** Cases (a), (b) and (c) all raise, the reporter is the person, and the panel says "Yes" for each | Build as designed. | No scope change. `report:personal-data` ships on its own before submission (your decision of 7 Dec). | None. |
| **B. Happened (9 Dec).** Case (b) is refused because the person isn't a customer, under either customer setting | I stop and bring you the scope change. | **Decided (D52):** `manage:servicedesk-customer` with `report:personal-data`, one major version, in the step 4 deploy. `forge install --upgrade -e development` on the dev site. | Probe P8b ran on 9 Dec: **B2**, handled by D53 (below). |
| ~~**B'.** Case (b) is refused only when ITH is restricted to added customers~~ | **Ruled out:** Max was refused under both Restricted and Open. | - | - |
| **C.** All raise, but the panel doesn't show for the licensed agent in case (c), or its resolver doesn't see them | Approval also works from the agent issue panel on the confirmation request, for the approver only. | None. | The issue panel's `confirmation_request` state gains Approve and Reject for the approver, with the same server checks as the portal. |
| **D.** The panel doesn't show for the portal-only customer in case (a) | This also breaks owner checks for portal-only customers, so it is a Phase 1 problem. I stop and bring you the logs before building anything. | Unknown. | Unknown. |
| **E.** The request is raised but its reporter isn't the person | D1's binding doesn't hold. I stop and bring you the result. | Unknown. | Unknown. |

### The plan for outcome B

1. **Scope. Decided (D52, 9 Dec):** `manage:servicedesk-customer` together with `report:personal-data`, in one major version, shipped in the step 4 deploy.
2. **Probe P8b** (development only, in Diagnostics, removed like P8; built 9 Dec, **ran 9 Dec on 3.0.0: B2**). "Add as customer, then raise":
   - It calls `POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer` as the app, then raises the P8 request again.
   - The docs say Add customers also needs the Service desk administrator permission, and only the site can tell us whether the app's account has it.
   - **Result:** the add returned HTTP 204 but was a silent no-op (Max wasn't in ITH's customer list), and the raise was refused again with HTTP 401, `sd.request.create.error.permission.requestor`. No 403, so P8b-4 wasn't needed.
3. ~~**If P8b passes (B1).**~~ **Not the outcome.**
   - Sending an approval tries to raise the request first. If Jira refuses it with the not-a-customer key that P8 recorded, the app adds the approver as a customer and tries once more.
   - The ledger records `approval.customer_added` (approver ref, desk id).
   - The setup text says that Countersign adds approvers as customers of the confirmation desk.
4. **B2 happened (9 Dec). Decided: D53** (DECISIONS.md, 9 Dec, later):
   - (i) **Chosen, as D53.** An org admin grants each manager the JSM customer role (a setup step, in PLAN.md and the Devpost known limitations). At send time the app adds the manager as a customer of the confirmation desk (idempotent), then raises. On a Restricted desk this lets the manager raise any request in that desk. A `sd.request.create.error.permission.requestor` refusal takes the existing failure path, and the agent panel says the manager needs the role, which only an org admin can grant.
     - **Deferred:** the "Check managers" directory flag (add, then Get customers, flag anyone missing). Built only if 12 Dec has slack.
     - **To cover in the S4 rewrite:** a manager with Jira (Software) access but no JSM role.
   - ~~(ii) The confirmation desk lets anyone raise requests.~~ **Ruled out by P8 (9 Dec):** Max was refused with ITH open to anyone too. The block is the site-level customer role, not the desk's channel setting.
   - ~~(iii) Outcome C's issue-panel approval for licensed managers.~~ **Dropped (D53):** licensed managers already get the portal panel (P8 case c).
5. **The [P8] build: unblocked 9 Dec, built 9 Dec (later).** DECISIONS.md open item 19 is resolved: app-raised confirmation requests notify the person they're raised for (ITH-50). What was built is in DECISIONS.md, "D53 built".

---

## 2. What step 4 delivers

- **"Caller can't sign in"** (D33). The agent marks it. The ledger records it. The panel then leads with manager approval and the callback, and keeps the owner check as a tripwire. It adds no points and waives nothing.
- **Manager approval** (D34, D35).
  - A confirmation request is raised as the app, on the manager's behalf, on the hidden type, with the same issue property and display condition as owner checks.
  - The manager opens it in their help center, confirms what D34 asks, and chooses Approve or Reject. Reject denies the check.
  - With no manager on file, it isn't offered, and the panel says why.
- **Built as a general "approval" factor.** Manager approval is its first type. Phase 3's teammate vouch becomes a second type, mostly by configuration (PHASE3-PLAN.md).
- **D40, in full:**
  - per-person directory entries in the ledger;
  - `directory.removed` with the old values;
  - a `directory.baseline` entry per existing row;
  - the import's writes moved to a queue consumer, with "Import running" on the admin page.
- **Removal of probe P8's code.** `src/core/jsm.ts` stays.

---

## 3. Data: migration v006

Every statement is idempotent and adds nullable or defaulted columns, as before. After the deploy you need **Run upgrade now**; the hourly fallback also runs it. No major version.

| Migration name | Statement | For |
| --- | --- | --- |
| `v006_factors_approver` | `ALTER TABLE factors ADD COLUMN IF NOT EXISTS approver_account_id VARCHAR(128) NULL` | The person an approval factor was raised for. `subject_account_id` keeps meaning the person being verified, for every factor type. |
| `v006_factors_slot` | `ALTER TABLE factors ADD COLUMN IF NOT EXISTS slot INT NULL` | The approval's number within its check (1 or 2). |
| `v006_factors_slot_unique` | A unique index on `(check_id, type, slot)` | Two clicks can't send two approvals: the second insert fails on the key. Existing rows have `slot` NULL, which a unique index allows. I'll check the TiDB DDL form when building; the fallback is a counter column like `owner_checks_sent`. |
| `v006_checks_cant_sign_in` | `ALTER TABLE checks ADD COLUMN IF NOT EXISTS cant_sign_in_at_ms BIGINT NULL` | The D33 mark. NULL means not marked. Who marked it is in the ledger. |
| `v006_checks_demo` | `ALTER TABLE checks ADD COLUMN IF NOT EXISTS demo BOOLEAN NOT NULL DEFAULT FALSE` | D23-demo. Step 12 sets it; step 4 only reads it. Adding it now saves a migration. |
| `v006_directory_phone_set_at` (step 5) | `ALTER TABLE directory ADD COLUMN IF NOT EXISTS phone_set_at_ms BIGINT NULL` | D41. It is in this migration because step 4's new import consumer is the code that writes it. |

`EXPECTED_MIGRATIONS` gains these names in this order.

**New factor status.** `awaiting_approver`, used by every approval type.

- Today, three files each hold their own copy of the "is this factor active" test: `src/core/portal.ts`, `src/core/reconcile.ts` and `src/core/panelView.ts`.
- They are merged into one `isActiveFactor(status)` in `src/core/types.ts`, built on `ACTIVE_FACTOR_STATUSES`. That way the new status can't be missed in one of them.

**Policy.** No new field (see Q1).

---

## 4. "Caller can't sign in" (D33)

**Actions.** Two agent actions in the agent resolver: `markCantSignIn` and `clearCantSignIn`.

**Who may act.** The same guard as every agent action:
- D23: not the subject;
- permission to work on the request;
- not on a finished request (1.1.3, read-only);
- not on a final check.

**Effect.**
- **Mark:** sets `cant_sign_in_at_ms` and writes `check.cant_sign_in` (actor: the agent, data `{}`).
- **Clear:** sets it back to NULL and writes `check.cant_sign_in_cleared`.
- Clearing is allowed (Q5) because the mark changes nothing in the proof.
- Neither action touches the score, the tier, the signals or the proof rules.

**What the panel changes** when the mark is set:
1. The factor sections are ordered as follows:
   1. manager approval;
   2. the callback (step 5);
   3. the owner check, with the note: "Still send it. If the account isn't really locked out, the real owner can answer 'This wasn't me'."
2. A lozenge at the top: "Caller can't sign in", marked by `<User>` at 10:02 (from the ledger), with a Clear link.
3. The proof line is unchanged. It is still worked out from the tier alone.

**Pure:** `factorOrder({ cantSignIn })` in `src/core/panelView.ts`, unit-tested.

---

## 5. Manager approval (D34, D35, D23, D23-demo)

### 5.1 The factor

| Field | Value |
| --- | --- |
| `type` | `manager_approval`. It is already in `FACTOR_LABELS` and counted as strong in `proof.ts`. |
| `status` | `awaiting_approver`, then `passed` (Approve), `denied` (Reject), `expired` (no answer within the window) or `void` (cancelled, check closed, reporter changed, manager on file changed). |
| `subject_account_id` | The check's subject (the person being verified). |
| `approver_account_id` | The manager on file **when it was sent**. |
| `sent_by_account_id` | The agent who sent it. |
| `expires_at_ms` | Sent time plus the response window (D26, Q1). |
| `slot` | 1 or 2. At most two manager approvals per check, like owner checks. |
| `confirmation_issue_*` | As for owner checks. Unique, so one confirmation request belongs to one factor. |

No code is involved. The approval counts because the expected signed-in account makes it inside Countersign's interface, and the server checks that (a project security rule). Comments never count.

### 5.2 Separation rules (pure: `src/core/approval.ts`)

`canSendApproval(...)` and `canApprove(...)` return `{ ok }` or `{ ok: false, reason, message }`.

| Rule | Sending | Approving | Relaxed on demo checks (D23-demo)? |
| --- | --- | --- | --- |
| The agent isn't the subject (D23) | yes | n/a | no |
| A manager is on file (D35) | yes | n/a | no |
| The approver isn't the subject | yes | yes | no |
| The approver isn't the agent sending it (D34) | yes | yes | **yes** |
| The approver isn't the agent who raised the original request for the caller (D34, Q2) | yes | yes | **yes** |
| The approver isn't an agent who recorded a callback on this check (D34; step 5) | yes | yes | **yes** |
| The approver is still the manager on file (Q3) | n/a | yes | no |
| No approval of this type is waiting, fewer than 2 were sent, and none passed | yes | n/a | no |
| The factor is still `awaiting_approver`, within its deadline, and the check is open | n/a | yes | no |

- **Who raised the original request** is read from the issue's creator when the approval is sent (`read:jira-work`, held). The check table doesn't store it.
- **On a demo check**, the relaxed rules let one judge play agent and manager. The panel shows the banner already decided: "Demo: in production a different agent must verify."
- **Every refusal is ledgered as `approval.refused`**, with the reason key. Like `verify.self_refused`, its event id is unique per attempt.

### 5.3 Sending (agent panel: `sendManagerApproval`)

1. Guard as above. Read the check, the factors and the subject's directory row. Refuse with the D35 text if no manager is on file.
2. Claim the slot: insert the factor with the next `slot`. A duplicate key means another click won the race, and the panel reloads.
3. **[P8]** Raise the confirmation request as the app, `raiseOnBehalfOf` the manager, on the hidden type, through the existing `raiseConfirmationRequest`.
   - New wording: `approvalRequestText(kind, sourceIssueKey)` in `src/core/approval.ts`. The summary is "Countersign: your approval is needed (ITH-52)", with no names in Jira text.
   - Under D53 (outcome B2), the app first adds the manager as a customer of the confirmation desk (idempotent), then raises. A `sd.request.create.error.permission.requestor` refusal takes step 6, and the panel says the manager needs the JSM customer role.
4. Save the confirmation issue on the factor, then set the `countersign-confirmation` property `{ v: 1, checkId, factorId }`. The same display condition (D4) then shows the panel.
5. Ledger `manager_approval.sent`:
   - actor: the agent;
   - data: factor id, confirmation key, the approver's ref (D39).
6. **On failure:**
   - Ledger `manager_approval.failed`, with the HTTP status and the JSM i18n key, never Jira's text.
   - The same orphan clean-up as owner checks: `ORPHAN_NOTE` and `closeOne`.
   - The slot is released, so a failed send doesn't use one of the two.
7. Reconcile with the agent as actor (`withReconcile`).
8. **Log:** `Manager approval sent check=<id> factor=<id> ms=...`, with no account id.

Cancelling a waiting approval reuses D26's cancel-with-reason, generalized from `cancelOwnerCheck` to `cancelFactor(type)`. It writes `approval.cancelled` and still counts as one of the two.

### 5.4 The manager's side (portal panel)

The portal resolver loads the factor by the confirmation key and **dispatches on its type**.

**Security requirement.**
- Owner actions (`confirm`, `getNewCode`, `deny`) refuse any factor that isn't an `owner_check`.
- The new `approve` and `reject` refuse any factor that isn't an approval.

Without this, a manager opening their request could reach the owner flow and get a code. A test covers each refusal (section 8).

**Views** (pure: `approvalView(...)` in `src/core/approval.ts`, built like `portalView`):

| Viewer | Factor or check state | The panel shows |
| --- | --- | --- |
| The approver | awaiting, check open | The question below, with Approve and Reject |
| The approver | passed / denied | "Thanks. The help desk can continue." / "Thanks, we've stopped this request." |
| The approver | expired / void / check closed | "This approval has expired." / "This approval was cancelled. Nothing is needed." / "This request is closed." |
| Anyone else | awaiting, check open | "Waiting for the manager to respond." |
| Anyone else | anything else | "This check is closed." |

**The question (D34).**

- **Heading:** "Approve a help-desk request for Olivia Owner?"
- **Body:** "The help desk has a request to reset Olivia Owner's password or MFA (request ITH-52). Before you approve, speak to Olivia yourself, over a channel you already trust: in person, a video call, or a number you already had for them. Don't use a number the caller gave you."
- **Two Checkboxes:**
  - "I spoke to Olivia myself, over a channel I trust."
  - "Olivia told me they asked the help desk for this."
- **Approve** (primary) is enabled only when both are ticked.
- **Reject** (danger) reads "Reject: they didn't ask for this" and is always enabled.

**How names and actions are filled in.**
- The subject's display name is read on the server, as the app (`read:jira-user`, held), and returned in the response. It is never logged or stored.
  - I use this rather than UI Kit's `User` component, which I haven't seen render for customer accounts in the portal.
- "Reset … password or MFA" comes from `CATEGORY_ACTIONS`, as in the owner text.

**Approve** (`approve`). The payload is `{ spokeDirectly: true, subjectAsked: true }`.
1. The viewer is the approver. `canApprove` passes. Both attestations are true; the server checks them and doesn't trust the button state.
2. `finishFactor(id, ['awaiting_approver'], 'passed')`. This is conditional, so a race or a second click does nothing.
3. Ledger `manager.approved`:
   - actor: the manager;
   - data: factor id and `attested: ['spoke_directly', 'subject_asked']`.
4. Reconcile with the manager as actor. That can verify the check, and it closes the confirmation request.

**Reject** (`reject`).
1. The viewer is the approver, and the factor is awaiting.
2. `finishFactor(... 'denied')`.
3. Ledger `manager.rejected`, actor: the manager.
4. Reconcile denies the check: a denied factor already denies it, and the tier floor goes to Critical.
5. Step 6's impersonation response treats this like "This wasn't me" (Q6).

### 5.5 Reconcile, proof and the gate

**`src/core/reconcile.ts`.**
- `planState`:
  - An active approval expires at `expires_at_ms` (reason `no_response`).
  - It is voided on a closed check, after the grace period.
  - A denied approval denies the check. Lockout logic stays owner-only.
- `missingLedger`:
  - Today it skips every factor that isn't an owner check. **That would lose `factor.expired` for approvals.**
  - It gains an approval branch:
    - repairs `manager_approval.sent`, `manager.approved` and `factor.voided`;
    - derives `factor.expired`, and `factor.voided` on a closed check.
  - On a check denied by an approval, the repaired entry is `manager.rejected`, not `owner.denied`; the event id stays `check.denied:{checkId}`.
- `confirmationsToClose` is already type-agnostic. The closing comment in Jira gets per-type wording.
- `factorDeadline` handles `awaiting_approver`.

**`src/core/proof.ts`.**
- `AVAILABLE_FACTORS` gains `manager_approval`, and `callback` in step 5. "Other factors are not yet available" then appears only when it's true.
- `proofSentence` takes which factor type denied the check:
  - for a manager: "Can't be verified: the person's manager rejected this request. Treat the caller as a possible impersonator. The request can only be cancelled."
  - for an owner: unchanged.

**The gate.**
- **No change.** It already counts distinct passed factor types from storage (D15, D24), so a passed manager approval counts as soon as it is stored.
- **Proof the lockout path can collect:**
  - Low: manager approval alone, or the callback alone.
  - Elevated, High and Critical: manager approval and the callback.
  - This is D33's "together they meet every tier".

**D29 (a reporter change on the confirmation request).**
- `onConfirmationReporterChanged` compares the new reporter with `approver_account_id` for an approval, and with the subject for an owner check.
- Otherwise it behaves as today: void the factor, write `confirmation.tampered`, add +30 to the original request.

**The manager on file changed while an approval is pending (Q3).**
- `canApprove` refuses, and reconcile voids the factor with "The manager on file changed."
- Sending again goes to the new manager. D40's entries show the change and who made it.

---

## 6. The agent panel

The panel gains one section, **Manager approval**, between the owner check and the ledger, or first when "Caller can't sign in" is set. Its states:

| State | The panel shows |
| --- | --- |
| No directory row, or no manager (D35) | "Manager approval isn't available: Olivia Owner has no manager in the Countersign directory. An admin can add one under Directory. Without it, a callback alone can verify only a Low-tier request; above that, the path is the break-glass override, which isn't in this build yet." |
| The viewing agent is the manager on file | "You are Olivia Owner's manager on file. Another agent must send this, and you approve it in the help center." Not shown on demo checks. |
| Ready | "Send manager approval to `<User>`" (LoadingButton), and "1 of 2 used" when one was used. |
| Waiting | "Waiting for `<User>` to approve. Expires at 10:42." Cancel with a reason. |
| Approved | "Approved by `<User>` at 10:31." |
| Rejected | A red section, the same as a denial: "The manager rejected this request." |
| Expired or cancelled, with one left | "The manager didn't answer in time. You can send it once more." |
| Both used | "Both manager approvals for this request have been used." |

- **Read-only rules.** The 1.1.3 rules apply: on a finished request nothing is clickable.
- **Controls.** `panelControls` gains `showApprovalSend` and `showApprovalCancel` and keeps them pure.
- **Refresh.** The panel already refreshes while proof is pending, and that includes a waiting approval.
- **"Caller can't sign in"** is a button at the top of the factor area (section 4).

**Contracts** (`src/forge/contracts.ts`):
- `PanelState.check` gains:
  - `cantSignIn: { atMs; byAccountId } | null`;
  - `approval: { available; reason; managerAccountId; canSend; canCancel; demo }`.
- `FactorView` gains `approverAccountId`.
- `OwnerViewResponse` becomes a union with an approval view.

---

## 7. Directory: per-person ledgering, the baseline, and the import on a queue (D40)

### 7.1 What is recorded

**Detecting changes.** A pure `directoryChanges(before, after)` in `src/core/directory.ts` (unit-tested) compares the row before and after:

| Event | When | Data (people as refs, D39) |
| --- | --- | --- |
| `directory.manager_changed` | added with a manager; the manager changed; the manager was removed | `person`, `oldManager`, `newManager` |
| `directory.privileged_changed` | added as privileged; the flag flipped | `person`, `old`, `new` |
| `directory.phone_changed` | the phone hash differs (added, changed or removed) | `person`, `oldMasked`, `newMasked`; `sameLastDigits: true` when both masks match |

- **What isn't recorded:** a new row without a manager, privilege or number writes no change entry; the import summary counts it.
- **What is never recorded:** the number, its hash or its ciphertext.
- **Event ids** are `{type}:{importId}:{personRef}`, so they are deterministic.
- `existingEntries` also returns `phone_masked`, so `oldMasked` is known.
- **`directory.removed`** first reads the row, then writes `oldManager`, `wasPrivileged` and `oldPhoneMasked` alongside `person`.
- **`directory.imported`** keeps its counts and gains `importId`. Its event id is `directory.imported:{importId}`.

### 7.2 The import on a queue

**The resolver** (`importDirectory`, admin only) does everything that needs the admin's own session, then hands over:

1. Parse, look up people as the admin (D38: exact visible email or account id), plan, and refuse on any error. **All of this as today.**
2. Encrypt the numbers here, so the clear number never enters a queue or storage.
3. For each changed row, work out its `directoryChanges` against the current rows. The old values are taken now, while the import lock (below) stops anything else changing the directory.
4. **Take the lock.** It is KVS `directory:import:running`, written with `keyPolicy: 'FAIL_IF_EXISTS'`. Two admins clicking at once can't both get it. The lock is deleted when the import finishes.
   - The import's progress is kept beside it, in KVS `directory:import`: `{ importId, state: 'running', startedAtMs, total, written: 0 }`.
   - The import is refused while another import, or the baseline, holds the lock.
5. **Store the job** in KVS, written with `kvs.setSecret`, so it is encrypted at rest:
   - the rows to write (account ids, ciphertext, masks, hashes, flags), the changes, and the actor;
   - **no emails**.
   - **It is stored in pieces of 100 rows,** under `directory:import:job:{importId}:{n}`:
     - the encrypted store allows 128 KiB per value;
     - 200 rows come to about 90 KB, which would leave too little margin as one value;
     - each piece is about 45 KB.
6. Push `{ kind: 'import', importId }` to the new **`directory`** queue. The event body is tiny; the job lives in KVS.
7. Return `{ ok: true, running: true, importId, counts }`.

**The consumer** (`directory-consumer`, function timeout 900 s, with a working budget of about 600 s):

1. Read the job. Stop if the progress record names a different import.
2. From `written` onwards, for each row:
   - ensure the refs;
   - **write the row first**, then its change entries;
   - every 10 rows, save the progress to `written`.
3. **Retries are safe:**
   - the job holds the ciphertext and the change set, so a retry writes the same row, and the deterministic ids drop duplicate entries;
   - writing the row first means the ledger never claims a change that wasn't made.
4. **D41 (step 5).**
   - `phone_set_at_ms` is set to the job's `createdAtMs` when the number was added, changed or removed.
   - It is left NULL when this is the initial import: the KVS marker `directory:initialImport` is absent.
5. If the budget runs out, push a continuation `{ kind: 'import', importId }` (the backfill pattern, D30).
6. **At the end:**
   - write `directory.imported`;
   - set `directory:initialImport` if this was the first import;
   - mark the progress `done` with the counts;
   - delete the job's pieces, then the lock.

**What the admin page shows:**
- **"Import running: 40 of 200 people written."** It polls `getImportStatus` every 2 s while running. Import and Remove are disabled.
- **"Imported. 12 added, 3 updated, 185 unchanged."** Shown when the import finishes.
- **A stalled import** (no progress for 10 minutes): "The import stopped at 40 of 200. Resume it."
  - Resume pushes the same `importId` again.
  - The hourly sweep also resumes a stalled import by itself.
  - Nothing is written twice.

**While an import runs,** removing a person is refused with "An import is running. Try again when it finishes." Step 12's demo loader must take the same lock.

### 7.3 The baseline (D40)

**When it runs.** After migrations succeed (install, upgrade, the hourly fallback), the migrations consumer pushes `{ kind: 'baseline' }` to the `directory` queue, unless KVS `directory:baseline` is already set.

**What it writes.**
- For each existing row, in account-id order and paged with continuations, one `directory.baseline` entry:
  - event id `directory.baseline:{personRef}`;
  - data: `person`, `manager` (ref), `privileged`, `phoneMasked`;
  - actor: Countersign.
- Then it sets `directory:baseline = { doneAtMs, rows }`.

**D41's exemption, decided here.**
- If the baseline found at least one row (our site), it also sets `directory:initialImport`. The baseline is then the "initial import", and the existing rows keep `phone_set_at_ms` NULL.
- If it found none (a fresh install), the marker stays unset, and the first real import is the initial import.

**Imports wait for it.** Imports are refused until the baseline has finished: "Countersign is recording the current directory first. Try again in a minute."

### 7.4 Manifest for the queue

One new consumer, `directory-consumer`, on queue `directory`, with function `directory-fn` (`timeoutSeconds: 900`).

- Per the App versions page, consumers aren't a major-version change.
- Per the async events limits:
  - at most 50 events per push;
  - 200 KB per request, or 100 KB for an event to a function with a timeout over 55 s;
  - a chain of at most 1000 pushes.
  - Our events are a few dozen bytes.

`forge lint` and `forge deploy --verbose` will confirm before deploying.

---

## 8. Tests (Vitest)

### Pure (`tests/core/`)

**`approval.test.ts`:**
- every separation rule, both with and without demo;
- D35;
- the slot limit;
- `approvalView` for the approver, for others, and for each status;
- the request text has no names.

**`directory.test.ts`:**
- `directoryChanges` for:
  - add with and without each field;
  - a manager change and removal;
  - a privilege flip;
  - phone added, changed and removed;
  - `sameLastDigits`;
  - unchanged rows;
- event ids are deterministic;
- the data never contains a number or a hash.

**`reconcile.test.ts`:**
- approval expiry, and voiding on a closed check;
- a denied approval denies the check, with `manager.rejected` repaired, not `owner.denied`;
- `factor.expired` is derived for approvals;
- lockouts still count only owner checks.

**`proof.test.ts`:**
- manager approval plus a callback meets every tier;
- manager approval alone meets only Low;
- the denial sentence for a manager.

**`panelView.test.ts`:** `factorOrder` with and without the mark; the new controls on finished requests.

**`portal.test.ts`:** the merged `isActiveFactor`.

### Forge layer (`tests/forge/`)

**Sending:**
- `sendManagerApproval` refuses: self, the manager as sender, the original request's creator, no manager, two used, the request done, a final check;
- each refusal writes `approval.refused`;
- success writes `manager_approval.sent` with a ref;
- a raise failure releases the slot and writes `manager_approval.failed` without Jira's text.

**The portal:**
- `approve` refuses a non-approver, missing attestations, an expired factor, and a changed manager;
- success writes `manager.approved` with the manager as actor;
- `reject` denies the check;
- **the owner's `confirm`, `getNewCode` and `deny` refuse a manager-approval factor, and `approve` and `reject` refuse an owner check.**

**Other:**
- D29 on an approval factor compares with the approver;
- "Caller can't sign in": mark and clear write their entries and change no score.

**The directory consumer:**
- resumes from `written`;
- a retry writes no duplicate entry;
- the initial import leaves `phone_set_at_ms` NULL, and a later import sets it;
- a stale lock is resumed by the sweep.

**The baseline:**
- is idempotent;
- sets the initial-import marker only when rows exist;
- blocks imports until it's done.

**The log check:** no account id or email in any new log line.

### Existing tests

They keep passing, including the test that no source mentions break-glass. The P8 probe tests are deleted with the probe.

---

## 9. Build order

**Before the P8 result** (nothing here depends on it):
1. Migration v006 and `isActiveFactor`.
2. D40, in full:
   - `directoryChanges`;
   - the queue consumer and the lock;
   - the admin page's running state;
   - the baseline;
   - the `directory.removed` fields.
3. "Caller can't sign in" (resolver, panel, ledger text).
4. The approval core: `src/core/approval.ts`, plus the reconcile and proof changes, with their tests.
5. Sending, the portal dispatch, approve and reject, and the panel section, written for outcome A.

**After the P8 result:**

6. **[P8]**
   - **A:** nothing to add.
   - **B:** stop for your scope decision, then P8b, then the B1 or B2 branch. **Happened: B2, so D53; unblocked 9 Dec (DECISIONS.md open item 19 resolved).**
   - **C:** approval in the issue panel for the approver.
   - **D or E:** stop.
7. Remove P8's probe code, then the TESTING.md scripts.

**Then step 5** (its own plan): the callback, `phone_set_at_ms` scoring, and the callback side of the separation rule.

**Deploy (one, for steps 4 and 5):**
- lint, typecheck, tests and `forge lint`, then deploy;
- you press **Run upgrade now** (or `forge install --upgrade` under outcome B);
- you run the scripts.

---

## 10. Site test outline (the TESTING.md scripts written at build time)

**Directory:**
- **S4-1 Baseline.** After Run upgrade now, the ledger has one `directory.baseline` per directory row, and the admin page says the baseline is done. Import is refused until then.
- **S4-2 Import with changes.** Change one manager, one number and one flag. "Import running" shows, then the counts. The ledger has exactly three per-person entries and one summary, with no digits beyond the masks.
- **S4-3 Same file again.** "Unchanged", and no new per-person entries.
- **S4-4 Remove a person.** `directory.removed` carries the old manager ref, the flag and the masked number.

**"Caller can't sign in":**
- **S4-5 Mark it.** The ledger entry is written; the score and tier are unchanged; manager approval is listed first; the owner check carries the tripwire note. Clear it, and its entry is written.

**Manager approval:**
- **S4-6 Send and approve.**
  - The manager sees "Approve a help-desk request for …" in their help center.
  - Approve stays disabled until both boxes are ticked.
  - After Approve, the agent panel shows "Approved by …".
  - A Low-tier check verifies.
- **S4-7 Reject.** The check is denied, the panel turns red, and Resolve is blocked.
- **S4-8 Separation.**
  - An agent who is the subject's manager can't send it.
  - Another agent opening the manager's request sees "Waiting for the manager to respond".
  - The subject opening it sees no code and no buttons.
- **S4-9 Expiry.** Leave it past the window: "didn't answer in time", one left. Send the second, and "both used" follows.
- **S4-10 Reporter change.** Change the reporter of the manager's request: the factor is voided and the original request gains +30.
- **S4-11 No manager on file.** The D35 text appears and no send button.

**Logs:**
- **S4-12** The `forge logs` lines for all of the above, with check and factor ids only.

---

## 11. Questions for you (each has my recommendation)

**Answered 8 Dec:** every recommendation below was accepted, and D42 is decided and built.

| | Question | Recommendation |
| --- | --- | --- |
| Q1 | Manager approvals use the owner response window (D26, default 30 minutes), or a separate setting? | **Same setting for now.** The agent can send a second one. A separate field is easy to add later. |
| Q2 | Does D34's "requesting agent" mean the agent who sends the approval, the agent who raised the request for the caller, or both? | **Both.** |
| Q3 | If the subject's manager on file changes while an approval is waiting? | **Void it**, with "The manager on file changed", and refuse an approval from the old manager. |
| Q4 | Should a recent **manager** change add risk, as D41 does for the number? It is the same attack on the trust root: get the manager changed to an accomplice, who then approves. | **Yes, as proposed D42:** +30 when the subject's manager on file changed in the last 14 days, with the same initial-import exemption. It needs `manager_set_at_ms` in v006. **Not built unless you agree.** |
| Q5 | Can "Caller can't sign in" be cleared? | **Yes, ledgered, no reason needed.** It changes no proof. |
| Q6 | Does a manager's Reject trigger the step 6 impersonation response, like "This wasn't me"? | **Yes.** |

---

## 12. Doc pages relied on

- **App versions** (which manifest changes make a major version; consumers and other modules are not on the list): https://developer.atlassian.com/platform/forge/versions/
- **Async events: consumer context, `timeoutSeconds` up to 900**: https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
- **Async events limits** (50 events per push, 200 KB per request, 100 KB per event above 55 s, 1000 chained pushes): https://developer.atlassian.com/platform/forge/limits-async-events/
- **KVS and Custom Entity Store limits** (240 KiB per value, 500-character keys): https://developer.atlassian.com/platform/forge/limits-kvs-ce/
- **KVS encrypted storage** (`setSecret` values up to 128 KiB; `keyPolicy: 'FAIL_IF_EXISTS'` refuses to overwrite an existing key, used for the import lock): https://developer.atlassian.com/platform/forge/storage-reference/kvs-api-secret/
- **JSM REST API, Get customers and Add customers** (`manage:servicedesk-customer`, checked with get-api-required-scopes; Add also needs the Service desk administrator permission): https://developer.atlassian.com/cloud/jira/service-desk/rest/
- **JSM REST API, Create customer request** (as recorded for P8): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
- **UI Kit Checkbox** (`label`, `isChecked`, `onChange`; checked with get-ui-kit-component-reference): https://developer.atlassian.com/platform/forge/ui-kit/components/checkbox/
