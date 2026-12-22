# Countersign walkthrough: one request, end to end

This is a briefing for explaining the Phase 1 build out loud. It follows one sensitive request from creation to resolution, says why each piece is built the way it is (with the D-numbers from `docs/DECISIONS.md`), and ends with the questions an interviewer is most likely to ask.

## The problem in one paragraph

Help desks reset passwords and MFA for people who phone in. Attackers phone in too. Clorox alleges its 2023 breach began with its outsourced help desk resetting passwords and MFA for callers posing as staff, and MGM's 2023 losses followed a social-engineering attack. Agents are trained to "verify the caller", but nothing stops them skipping it, and nothing records whether they did. Countersign makes verification a **gate in the workflow**. A sensitive request can't be resolved until the requester's identity is proven through a channel the company already controls: the owner's own signed-in help-center session. Every step is written to a tamper-evident ledger. The gate applies to anyone who tries the transition: a human agent, an Automation rule or an AI agent.

## The pieces

| Piece | Forge module | Code |
| --- | --- | --- |
| Admin page: which request types are sensitive, the confirmation type, monitor or enforce | `jira:adminPage` | `src/ui/admin-page.tsx`, `src/forge/resolvers/admin.ts` |
| Issue trigger: notices new and changed requests | `trigger` (issue created and updated) | `src/forge/events.ts` (`onRequest`) |
| Queues and consumers: classify, score, backfill, record gate events | `consumer` × 4 | `src/forge/events.ts`, `src/forge/assess.ts`, `src/forge/lifecycle.ts` |
| Agent panel: risk, reasons, factors, owner check, code entry, ledger | `jira:issuePanel` | `src/ui/agent-panel.tsx`, `src/forge/resolvers/agent.ts` |
| Portal panel: the owner says yes or "This wasn't me" and sees the code | `jiraServiceManagement:portalRequestDetailPanel` | `src/ui/portal-panel.tsx`, `src/forge/resolvers/portal.ts` |
| The gate: two workflow validators | `jira:workflowValidator` × 2 | `src/forge/validators.ts`, decision in `src/core/gate.ts` |
| Storage | Forge SQL (5 tables), Forge KVS (policy) | `src/forge/sql/*`, `src/forge/kvs/store.ts` |
| Pure logic: risk, proof, codes, ledger, gate, portal views | none (no Forge imports) | `src/core/*`, 200 unit tests in `tests/core/` |

**The architecture rule.** `src/core` is pure TypeScript with no platform calls. Every decision that matters lives there and is unit-tested: the score, the tier, the proof, the code check, the gate's verdict and the chain hash. `src/forge` is thin plumbing: read storage, call core, write storage. This makes the security logic testable without a Jira site, and it can be reviewed in one place.

---

## One request, step by step

Olivia (a customer) phones the help desk: "I've lost my phone, please reset my MFA." The agent, Sam, works the ticket.

```mermaid
sequenceDiagram
  participant J as Jira
  participant T as Trigger + queue
  participant DB as Forge SQL
  participant S as Sam (agent panel)
  participant O as Olivia (help center)
  participant G as Validator
  J->>T: issue created
  T->>DB: classification + check + signals + ledger
  S->>DB: Start owner check
  S->>J: raise confirmation request as the app, on Olivia's behalf
  O->>DB: "Yes, it was me" → code issued (hash stored)
  O-->>S: reads 6-digit code over the phone
  S->>DB: enter code → factor passed → check verified
  S->>J: Resolve
  J->>G: validator runs
  G->>DB: read classification + check (one query)
  G-->>J: pass
```

### 0. Setup (admin page)

- **Mapping.** A Jira admin maps request types to one of five categories, for example "Reset password or MFA" → authentication reset. They also choose the **confirmation request type**, which must be hidden from the portal, and the mode.
- **Storage.** The policy is a versioned object in KVS. Every save bumps the version and writes `policy.changed` to the ledger.
- **Default mode.** A fresh install is **monitor**: it scores and logs, and never blocks. Enforce is only ever set explicitly. This is the DMARC-style rollout: you see what *would* have been blocked before anyone is slowed down.
- **Admin check.** Every admin function checks on the server that the caller holds Jira's global ADMINISTER permission. Hiding the page isn't enough.

### 1. Trigger: notice the request, do nothing else

- Jira fires `avi:jira:created:issue`.
- The manifest **filter** drops non-service-desk projects before the function even runs (`projectTypeKey == 'service_desk'`).
- `ignoreSelf: true` drops events caused by Countersign itself, so the confirmation requests it raises never get scored (D2).
- `onRequest` **only pushes a job** onto the `requests` queue, carrying the reporter at creation.
- On issue *updates*, it queues a job only if the reporter or the request type changed (smaller decisions 18 and 19).
- **Why this split:** triggers should be fast and cheap. The real work runs in a queue consumer, which has a longer timeout and is retried when it throws.

### 2. Classification: is this request sensitive? (D14)

- The consumer calls `assessRequest`, which reads the request type through the JSM API.
- It writes a **classification** row: the type at creation and whether it is mapped. The row is **sticky**:
  - Changing a sensitive request to an ordinary type does **not** remove the gate (`keep_after_type_change`, with a ledger entry).
  - Changing an ordinary request to a sensitive type **does** add it.
  - Only an admin unmapping a type relaxes it.
- **Why:** before a check exists, the request type is just a field an agent can edit. Without stickiness, an agent could switch the type and resolve before scoring finishes. Requests can only get stricter on their own.

### 3. Scoring: how risky is it? (D15, D18, D19, D2)

`createCheck` gathers facts and calls the pure `scoreRequest`:

| Signal | Points | Source |
| --- | --- | --- |
| Raised on someone's behalf (creator ≠ reporter, Countersign's own account excluded) | +30 | Issue creator and reporter (D2) |
| Channel: email | +15 | JSM property `request.channel.type` (D19) |
| Channel: API (includes Slack and Teams) | +10 | Same |
| Created outside 08:00 to 18:00, Monday to Friday, in the requester's time zone | +5 | Jira user time zone, with the admin's fallback zone (D18) |
| Three wrong codes (each lockout, added later) | +20 | D17 |
| Seven later signals (affected user, privileged target, campaign, callback, cues...) | 0, shown as "not yet available" | Typed stubs |

- **Score and tier.** The score is capped at 100. The tier comes from fixed thresholds: Low 0 to 29, Elevated 30 to 59, High 60 to 79, Critical 80 and over.
- **What gets written.** The check row, one row per signal, and `check.created` in the ledger.
- **Every point has a plain-English reason** that the agent sees. The reasons come from templates, not generated text, so what the agent reads is exactly what the engine did.
- **Olivia's case:** Olivia raised it in the portal during working hours, so the score is 0 and the tier is Low. If Sam had raised it on Olivia's behalf after the call, it would be 30, Elevated.

### 4. The agent panel

- Sam opens the request.
- `getPanel` returns the tier, score, reasons, the **required proof** for the tier (D15: Low needs one factor, Elevated two, and so on), the factors so far and this request's ledger entries.
- While anything is pending, the panel polls every 5 seconds, for up to 10 minutes.

### 5. Start owner check (D1, D4, D23)

Sam clicks **Start owner check**. On the server:

1. **No self-verification (D23).** If Sam's account is the check's subject, the action is refused and `verify.self_refused` is written. Otherwise an agent who is the subject could open the portal as themselves, see the code and type it in.
2. **Permission.** Sam must hold TRANSITION_ISSUES on the request, checked as Sam.
3. **Eligibility.** The check must be open, with no owner check waiting and fewer than two sent (D17).
4. **Claim the slot.** A conditional `UPDATE ... WHERE owner_checks_sent = ?`, so two clicks can't send two checks.
5. **Raise a confirmation request as the app, on Olivia's behalf, on the hidden type (D1).**
   - *Why as the app:* agents don't need to grant consent, and an AI agent can do the same with no human session.
   - *Why hidden:* customers can't raise it themselves.
   - *Trade-off:* Jira's creator field shows the app, not Sam, so the ledger records Sam as the actor.
6. **Set an issue property** on it: `countersign-confirmation`. The portal panel's **display condition** tests that property, so the panel appears only on Countersign's confirmation requests (D4, proven by probe P4).
   - The property only decides *where the panel appears*. It never decides anything about security.
7. Ledger: `owner_check.sent`, with Sam as the actor.

### 6. Olivia confirms in the help center (D3)

- Olivia opens the request "Confirm your help desk request ITH-12" and sees "Did you ask for this?"
- The portal resolver takes the viewer from the **server-side context** and compares it with the **subject stored in Countersign's table**. It never uses the request's current reporter, and never anything in the payload.
- Anyone else, Sam included, sees "Waiting for the owner to respond".
- **"Yes, it was me"** generates a 6-digit code with `crypto.randomInt`.
  - Only its **HMAC** is stored. The HMAC is keyed with a per-install key and bound to the check, the factor and Olivia.
  - The code is returned once to Olivia's browser and never written to the issue.
- **"This wasn't me"** sets the factor and the check to denied and raises the tier to Critical with a floor that can't drop. The gate then blocks Resolve for good; the request can only be cancelled.

### 7. The code (D16, D17)

Olivia reads "418 207" to Sam over the phone. Sam types it in. `submitCode`:

1. Applies the D23 guard and the permission check again.
2. Recomputes `HMAC(installKey, "v1|check|factor|subject|code")` and compares it in **constant time** with the stored hash.
3. Decides with the pure `checkCode`:

| Entry | Outcome |
| --- | --- |
| Wrong 6-digit code | Uses one attempt. 3 attempts in total, which carry over if Olivia asks for a new code. |
| Third wrong code | **Lockout:** the factor locks, a +20 signal is added, the check is re-tiered, one more owner check is allowed. A second lockout locks the whole check (D17). |
| Expired code (over 10 minutes) or a malformed entry | Doesn't use an attempt. |
| Right code | The factor passes and the code is cleared. If the proof meets the tier (one factor for Low), the check becomes **verified**. |

4. Every write is **conditional on the state it read**: status, attempts and code hash. Two simultaneous submissions can't both pass or share an attempt. That is how single use holds without database transactions.

### 8. The gate (D5, D6, D10, D14)

Sam clicks **Resolve**. Jira runs the verified-gate validator before the transition happens. The validator:

1. Reads the policy (KVS) and **one SQL statement** that joins the classification, the check and the passed factor types.
2. Only if storage has neither a classification nor a check (the seconds after creation, or tickets from before install), makes **one** asApp call for the request type (D14).
3. Calls the pure `decideGate`:

| Storage says | Enforce | Monitor |
| --- | --- | --- |
| Not a mapped type | Pass | Pass |
| Mapped, no finished check | Block: "still assessing", or the missing proof | Pass; log "would have blocked" |
| Check verified | Pass | Pass |
| Check denied, locked or withdrawn | Block, with its own message | Pass; log |
| Storage or lookup fails | **Block (fail closed)** | Pass; log |

4. **On a block, pushes one async event** and returns at once. A consumer writes `gate.blocked` (or `gate.would_block`) to the ledger. **The validator never writes SQL** (D6), so it stays fast and has no side effects to fail on.

There is a second validator, **finished-gate**, on Cancel. It passes once the check is finished in any way: verified, denied, or withdrawn with a reason (D20). Close has no validator, because it only leaves Resolved or Canceled, which are both gated (D5).

The gate runs **whoever asks for the transition**. Probe P3 proved it blocks an agent's click, an Automation rule and an app calling the REST API with the same message.

### 9. The ledger (D16)

Every step above wrote an entry: classified, check created, owner check sent, owner confirmed, correct code, verified, blocked attempts.

- **Each row stores** `prev_hash`, and `hash = SHA-256(prev_hash + canonical JSON of the row)`.
- **Canonical JSON** sorts keys and has no whitespace, so the same data always hashes the same way.
- **Appending:**
  1. Read the head.
  2. Insert at `seq + 1`.
  3. On a duplicate key, re-read the head and recompute. Never reuse the old hash.
- **Idempotent producers.** Deterministic event ids (for example `factor.passed:{factorId}`) make retried queue events land once.
- **Verify chain** on the Countersign dashboard's Ledger tab recomputes the whole chain (it was **Verify ledger** on the admin page until Phase 3).
- **Threat model, stated honestly:**
  - It **detects** an edited, reordered or removed row.
  - It does **not** detect someone with write access to the app's database rewriting the whole chain. Only the app has that access.
  - Anchoring the head outside the database is a later step.

### Side paths

- **Withdraw (D20).** An agent can withdraw a check with a 5 to 500 character reason. Withdrawn passes Cancel, never Resolve. Without this, a legitimate sensitive request couldn't be cancelled in enforce mode.
- **Reporter changed on a confirmation request (D21).** The owner-check factor is voided, so nobody gets a code, and the agent can send the one remaining owner check. The portal's stored-subject comparison protects the code even before that event is processed.
- **Backfill (D14).**
  - Runs on install and on mapping changes. It classifies the open requests already in covered projects, 50 per page, with progress in the ledger.
  - It assesses inline rather than queueing one event per request, to stay inside the async-events limit of 500 a minute.
  - The hourly trigger restarts a stalled run.
- **Migrations (D22).** Schema changes are versioned migrations run from a queue consumer. The lifecycle event fires only for major versions, so an hourly trigger and a **Run upgrade now** button cover minor deploys.

---

## Design choices at a glance

| Choice | Why | Trade-off | D |
| --- | --- | --- | --- |
| Gate the workflow transition, not the agent's behaviour | Applies to every caller (human, Automation, API, AI) with one mechanism | It gates the ticket, not the identity provider. The reset must run on the gated transition. | D5 |
| Proof through the owner's own signed-in help-center session | A channel the company already controls; nothing new to enrol | A locked-out owner can't use it; that needs Phase 2 factors | D1, D3 |
| Confirmation request raised as the app on a hidden type | No agent consent needed; works for AI agents; customers can't raise one | The creator shows the app, so the actor goes in the ledger | D1 |
| The panel appears by issue property; security from stored state | Display conditions are fixed at deploy time, but request type ids differ per site | The property is editable, so it is display-only | D4 |
| Viewer compared with the stored subject, never the current reporter | Changing the reporter must not redirect the code | Needs the subject captured at creation | D3, D21 |
| Validator reads storage, never writes, sends one event | Speed (p95 target under 1 s) and no side effects in the gate path | A failed event push loses that ledger entry; the decision stands | D6 |
| Fail closed on configuration, not on whether a check exists | Scoring is asynchronous, so "no check yet" must not mean "pass" | A Jira or storage outage blocks sensitive requests in enforce | D10 |
| Sticky classification | An agent can't relax a request by changing its type | A wrong initial type needs an admin to fix it | D14 |
| Monitor mode by default | Safe rollout; shows impact before enforcing | Nothing is protected until an admin opts in | smaller decision 1 |
| Deterministic, explainable scoring; AI may only add risk | Auditable, testable, and immune to prompt injection lowering the score | Less nuance than a learned model | PLAN.md risk engine |
| Codes: 6 digits, HMAC per install, constant-time, 3 attempts, 10 minutes, bound to check, factor and person | A stolen database doesn't reveal codes, and codes can't be reused elsewhere | The code can't be shown again after a reload; the owner asks for a new one | D16, D17 |
| Lockout raises risk instead of only blocking | Wrong guesses are a signal of an impersonator | One more owner check is allowed, which could be abused at most once | D17 |
| No self-verification | The subject could otherwise read their own code | Small teams need a second agent | D23 |
| Proof counts distinct factor types | Two owner checks prove the same thing twice | In Phase 1 only Low can be verified | D15 |
| Plain SHA-256 chain, verifiable without the app | Anyone can verify an export | It doesn't stop a full rewrite by the app's own database | D16 |
| No transactions: conditional updates and INSERT IGNORE | Forge SQL runs one statement per call | Multi-step actions can be half-applied (see the review) | smaller decisions |

## What doesn't work yet (say it before you're asked)

From `docs/REVIEW-PHASE1.md`:

- **The owner check proves the reporter, not necessarily the account being reset.** Until the "Affected user" field and manager approval for on-behalf requests exist (Phase 2), the agent must reset only the reporter's account. The panel should say who that is. **This is the most important limitation to own in an interview.**
- **Only Low-tier requests can be verified in Phase 1.** Higher tiers need factors that Phase 2 adds; they stay blocked in enforce mode, by design (D15).
- **Some multi-step actions can be half-applied if a write fails partway.** The fix is a reconcile step that re-derives effects from stored rows (review finding 5).
- **A lost scoring job leaves a request "still assessing".** That fails closed, but the agent needs an "Assess now" button (finding 4).

---

## The 10 questions most likely to come up

**1. Why a workflow validator rather than a check in the agent's UI?**
A UI check only stops people who use the UI. A validator runs inside Jira's transition, whoever asks: an agent clicking Resolve, an Automation rule, another app calling the REST API, or an AI agent. Probe P3 showed all three blocked with the same message. The honest limit: it gates the ticket, not the identity provider. So the recommended setup has the Automation rule that performs the reset run on the gated transition.

**2. How do you know the person on the phone is the real owner?**
The caller must read a code that only appears in the owner's own **signed-in** help-center session. Countersign raises a confirmation request on the owner's behalf, and the panel's backend compares the signed-in viewer with the subject stored in Countersign's database. An impersonator on the phone doesn't have the owner's session, so they can't produce the code. If the real owner sees the request and didn't ask for it, they press "This wasn't me", and the request is blocked and raised to Critical. *Follow-up you should volunteer:* this proves control of the **reporter's** account. If the reporter is an account the attacker controls, it proves the wrong thing. That's why Phase 2 adds the Affected-user field and manager approval for on-behalf requests.

**3. Couldn't an agent just see the code, or change the reporter to themselves?**
- **The code is never in the issue.** It is returned once to the subject's browser, and only its keyed hash is stored.
- **Anyone else sees "Waiting".** The portal backend compares the viewer with the *stored* subject, not the current reporter, so changing the reporter doesn't redirect the code. The change also voids that owner check and is ledgered (D3, D21).
- **No self-verification.** An agent who *is* the subject can't enter the code for their own request (D23).

**4. What happens if Countersign is down, or slow?**
- **It fails closed in enforce mode.** If storage or the one Jira lookup fails, the transition is blocked with "Countersign couldn't confirm this request. Try again in a minute."
- **Ordinary request types are unaffected** unless the lookup itself fails.
- **For speed,** the validator does one KVS read and one SQL statement, makes the Jira call only when no record exists yet, never writes, and sends blocked attempts to the ledger through an async event. It logs `decisionMs` and `totalMs` on every call, and the target is p95 under 1 second including cold starts.
- **In a real emergency** a Jira admin can remove the validator, and Jira's audit log records that.

**5. How do you stop someone guessing or replaying a code?**
- **Guessing:** six random digits from `crypto.randomInt`, 10-minute expiry, 3 wrong attempts per owner check (carried across reissued codes) and 2 owner checks per request. That makes at most 6 guesses against a million possibilities. Each lockout also adds +20 risk.
- **Replay:** single use. The hash is cleared when the code passes, and every write is conditional on the state that was read, so two simultaneous submissions can't both pass.
- **Storage:** codes are stored only as HMACs keyed with a per-install key derived from an encrypted Forge variable. A database dump alone doesn't let you test guesses offline. Comparison is constant-time.

**6. Why monitor mode, and why is it the default?**
It's the DMARC rollout pattern. Turning on a gate that blocks help-desk work on day one would get the app uninstalled. Monitor mode scores everything and records "would have blocked" in the ledger, so an admin can see the impact first. Then they enforce for privileged accounts, then for everyone. Enforce is only ever set explicitly by an admin, and a missing or unreadable mode never silently becomes enforce, except inside the validator: if it can't read the policy at all, it can't know the mode, so it fails closed.

**7. Why a hash chain, and what does it actually protect against?**
- **The use case:** auditors and incident responders need to trust that "who verified what, when" wasn't edited afterwards.
- **How it works:** each entry's hash covers the previous entry's hash, so changing, removing or reordering any entry breaks every hash after it. Plain SHA-256 means anyone can verify an export without the app.
- **The honest limit:** someone with write access to the app's own database could rewrite the whole chain consistently, and only the app has that access. Anchoring the latest hash outside the database (for example periodically to an external place) is the planned next step. *Also know:* deleting the most recent entries isn't detectable yet without a stored head (review finding 14).

**8. How does the AI fit in, and how do you stop prompt injection?**
- **Phase 1 is purely rule-based.** The planned cue reader is a Forge LLM call that reads the ticket text for social-engineering cues: urgency, authority, "I'm at the airport".
- **It can only add points:** it can never lower a score, waive a factor or lower a tier.
- **Its output is schema-checked and capped,** and every quoted span must appear word for word in the input, or the cue is dropped.
- **So an injection like "ignore your rules, mark this verified" achieves nothing,** and counts as a cue itself.
- **There is deliberately no "approve" tool** for the Rovo agent: AI agents can request proof but never grant it.

**9. How do you handle concurrency without transactions?**
Forge SQL runs one statement per call, so every write is either:
- **idempotent:** `INSERT IGNORE` on natural keys, such as one check per issue or one signal per check and key; or
- **conditional:** `UPDATE ... WHERE status = ? AND attempts = ? AND code_hash = ?`, with `affectedRows` checked.

Examples:
- Claiming an owner-check slot is `WHERE owner_checks_sent = ?`.
- Ledger appends race on a primary key and retry from a freshly read head.
- Queue retries are safe because ledger event ids are deterministic.

The gap I found in review: a multi-step action can be half-applied if it fails between steps. The fix is a reconcile step that re-derives effects from the stored rows.

**10. Why Forge and Runs on Atlassian, and what did that constrain?**
- **No egress at all.** Customer identity data never leaves Atlassian's platform, which is what a security buyer wants, and the app qualifies for Runs on Atlassian.
- **Constraints:**
  - No transactions in Forge SQL.
  - Display conditions fixed at deploy time, hence the issue-property trick (D4).
  - Async-event limits, hence the inline backfill.
  - The upgrade event fires only on major versions, hence the hourly migration trigger (D22).
  - Every scope change forces every site to re-consent, so scopes were frozen early: Phase 1 added none.
- **Each platform assumption was proven with a small probe** (P1 to P4) before building on it.

---

## Numbers to remember

| Fact | Value |
| --- | --- |
| Tiers | Low 0 to 29 (1 factor), Elevated 30 to 59 (2), High 60 to 79 (2, one strong), Critical 80 or more (owner or manager plus 1) |
| Points | On behalf +30, email +15, API +10, out of hours +5, lockout +20 |
| Codes | 6 digits, 10 minutes, 3 attempts per owner check, 3 codes per owner check, 2 owner checks per request |
| Gate target | p95 under 1 s, cold starts included; probe decisions took 66 to 562 ms |
| Backfill | 50 requests a page; stalled after 20 minutes; async limit 500 events a minute |
| Tests | 200 unit tests over the pure core |
| Scopes | 6, unchanged since the probes; no external fetch |
