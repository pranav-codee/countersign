# Countersign: decisions and platform findings

Newest first. Each entry gives the decision, the evidence and the consequence for the build.
"Decided" marks your decisions. "Proposed" marks recommendations that still need your agreement.
Times are UTC. Log lines are from `forge logs -e development` on 5 Dec 2026.
PLAN.md was updated on 5 Dec to match every decision below. From 5 Dec, PLAN.md is the working source of truth, and the plan doc is synced from it.

---

## Index of decisions

Every D-number, in number order. Entries from 7 Dec on are below; older ones are in `docs/decisions/2026-12-05-to-06.md`.

| D | Title | Summary | File |
| --- | --- | --- | --- |
| D1 | Confirmation requests | Raised as the app, on a hidden request type. | docs/decisions/2026-12-05-to-06.md |
| D2 | Own-account exclusion | The "raised on someone's behalf" signal ignores Countersign's own account. | docs/decisions/2026-12-05-to-06.md |
| D3 | Portal viewer check | The portal panel compares the viewer with the stored subject; only the subject sees a code. | docs/decisions/2026-12-05-to-06.md |
| D4 | Portal display condition | The portal panel shows only on requests carrying an issue property the app sets. | docs/decisions/2026-12-05-to-06.md |
| D5 | Gate scope | The gate blocks completion for every caller; Cancel is gated, Close is not. | docs/decisions/2026-12-05-to-06.md |
| D6 | Gate latency | Lean validator, blocked attempts ledgered through an async event, p95 under 1 s. | docs/decisions/2026-12-05-to-06.md |
| D7 | Queues | Confirmation requests stay out of agent queues; the app never edits queues. | docs/decisions/2026-12-05-to-06.md |
| D8 | Rovo agent invocation | Invoked from chat, Automation or MCP, never assigned. | docs/decisions/2026-12-05-to-06.md |
| D9 | Forge LLMs | What the cue reader needs; payment decision pending. | docs/decisions/2026-12-05-to-06.md |
| D10 | Gate failure rule | Fails closed on configuration, not on whether a check exists. | docs/decisions/2026-12-05-to-06.md |
| D11 | Validator rule | The validator rule in the security and design rules reworded. | docs/decisions/2026-12-05-to-06.md |
| D12 | Queue check scope | The queue check needs no new scope. | docs/decisions/2026-12-05-to-06.md |
| D13 | Rovo in Automation | Checked in Phase 3. | docs/decisions/2026-12-05-to-06.md |
| D14 | Validator reads | Storage first; one Jira request-type read only as a fallback. | docs/decisions/2026-12-05-to-06.md |
| D15 | Tiers and proof | Tiers as in PLAN.md; proof counts distinct factor types. | docs/decisions/2026-12-05-to-06.md |
| D16 | Keys | Per-install code key from an encrypted variable; plain SHA-256 ledger chain. | docs/decisions/2026-12-05-to-06.md |
| D17 | Lockout | Three wrong codes is a risk signal. Amended 8 Dec: a locked check stays locked; Withdraw, then Cancel. | docs/decisions/2026-12-05-to-06.md |
| D18 | Working hours | 08:00 to 18:00, Monday to Friday, in the subject's Jira time zone. | docs/decisions/2026-12-05-to-06.md |
| D19 | Request channel | Read from the request.channel.type property. | docs/decisions/2026-12-05-to-06.md |
| D20 | Withdraw | A check can be withdrawn with a reason. | docs/decisions/2026-12-05-to-06.md |
| D21 | Reporter change (void) | A reporter change on a confirmation request voids that factor. | docs/decisions/2026-12-05-to-06.md |
| D22 | Database upgrades | Migrations without a major version: hourly fallback and Run upgrade now. | docs/decisions/2026-12-05-to-06.md |
| D23 | Self-verification | Nobody verifies their own request (D23-demo extension: DECISIONS.md (this file)). | docs/decisions/2026-12-05-to-06.md |
| D24 | Gate re-checks proof | A verified check whose tier rises blocks again. | docs/decisions/2026-12-05-to-06.md |
| D25 | Reconcile | Actions write their own fact; everything after is derived. | docs/decisions/2026-12-05-to-06.md |
| D26 | Response window | The owner response window, and cancelling an owner check. | docs/decisions/2026-12-05-to-06.md |
| D27 | Subject without created event | How the subject is found when there is no created event. | docs/decisions/2026-12-05-to-06.md |
| D28 | Ledger head anchor | The head anchor and resumable verification. | docs/decisions/2026-12-05-to-06.md |
| D29 | Reporter change (risk) | A reporter change on a confirmation request adds +30; amended in 1.1.1 to key on the new reporter. | docs/decisions/2026-12-05-to-06.md |
| D30 | Backfill pages | The backfill records each page once. | docs/decisions/2026-12-05-to-06.md |
| D31 | Sweep and Assess now | The hourly sweep, and the Assess now button. | docs/decisions/2026-12-05-to-06.md |
| D32 | Reporter change on the request | Proposed 6 Dec. Closed by D82: the change is recorded and blocks; it adds no score. | docs/decisions/2026-12-05-to-06.md |
| D33 | Caller can't sign in | Recorded, not trusted; changes only the factor order. | DECISIONS.md |
| D34 | Manager confirms | What the manager confirms, and who may not be the manager. | DECISIONS.md |
| D35 | No manager | Without a manager on file, manager approval is not offered. | DECISIONS.md |
| D36 | Video order | The lockout scene comes first. | DECISIONS.md |
| D37 | Purpose keys | One key per purpose, derived with HKDF. | DECISIONS.md |
| D38 | Directory | The directory and its CSV import. | DECISIONS.md |
| D39 | People refs | The ledger names people only by an opaque ref. | DECISIONS.md |
| D40 | Directory ledgering | Every directory change is ledgered per person, with a baseline. | DECISIONS.md |
| D41 | Fresh number | A number on file set in the last 14 days adds +30; initial import exempt. | DECISIONS.md |
| D42 | Fresh manager | A manager changed in the last 14 days adds +30; initial import exempt. | DECISIONS.md |
| D43 | Bypass detection | The hourly sweep records a sensitive request completed without passing the gate, once. Amended by audit B: denied and withdrawn checks are watched too, lists are paged, and monitor-mode entries count only near the transition. Denied and withdrawn ones count only if Done after a KVS cutover. | DECISIONS.md |
| D44 | Failed scoring reads | A failed channel or directory read is retried, never scored 0. | DECISIONS.md |
| D45 | CSV columns | A directory CSV must name all four columns. | DECISIONS.md |
| D46 | Cue points | Proposed: +5 for urgency, authority and travel or new device; +10 for bypass, secrecy and AI instructions; cap +25. | DECISIONS.md |
| D47 | Requester not in the directory | +30 when the directory has rows and the requester has none; unavailable while it is empty. The panel states the dead end. Amended by D78 for an empty directory. | DECISIONS.md |
| D48 | One fresh directory-rooted factor | At most one factor resting on a manager or number changed in the last 14 days counts toward proof. | DECISIONS.md |
| D49 | Gate tier from stored signals | The gate judges by the higher of the stored tier and the tier its stored signals and floor imply. | DECISIONS.md |
| D50 | Not a JSM request | An issue the request lookup answers 404 for, with no request type, is classified unmapped. | DECISIONS.md |
| D51 | Flagged for review | An unmapped request whose words ask for a sensitive change gets a label and a ledger entry; no score, no gate. | DECISIONS.md |
| D52 | Customer and privacy scopes | `manage:servicedesk-customer` and `report:personal-data` in one major version, shipped in the step 4 deploy. P8 ended in outcome B; B2(ii) ruled out. P8b: B2; the app can't grant the customer role. | DECISIONS.md |
| D53 | B2: setup and a clear refusal | An org admin grants each manager the JSM customer role; the app adds the manager to the confirmation desk, then raises; a refusal says why. Option (iii) dropped; the "Check managers" flag deferred. Built 9 Dec (later), with the probe code removed. | DECISIONS.md |
| D54 | factors.status width | Migration v007 widens factors.status to VARCHAR(32); truncated rows are voided by ordinary SQL after the runner; the send refuses until v007 has run; a test checks every written value against its column's width, and the SQLite test database enforces the widths. | DECISIONS.md |
| D55 | Callback to the number on file (step 5) | Built as planned in docs/STEP5-PLAN.md: a `callback` factor (confirmed, didn't ask, not reached; 2 attempts by slot), a ledgered reveal bound to this agent, check and number for 1 hour, the D41 +30 now scored, +15 for no number on file, +30 for a number on another row. No scope, module or migration. | DECISIONS.md |
| D56 | Impersonation response (step 6) | Built as planned in docs/STEP6-PLAN.md with amendments A to F: a queue consumer runs flag, priority, security request (exactly once: KVS key, then label search, then create), internal note and link once per denied check, up to 3 tries; Report impersonation as an `agent_report` factor; caller numbers as keyed hashes (v008) with +20 and +40 signals. No scope. | DECISIONS.md |
| D57 | Q5: the LLM module and the cue reader | Amended 14 Dec: no payment method, so no `llm` module and no `@forge/llm`; the model reader is designed but not enabled; the phrase list stays the cue reader; the dashboard shows "AI cue reader: phrase list only". | DECISIONS.md |
| D58 | Agent tool caller check | Read tools need BROWSE_PROJECTS, write tools TRANSITION_ISSUES; asUser first, then `/permissions/check` as the app for the context account; a clear no is final; neither answering refuses with "Use the Countersign panel". | DECISIONS.md |
| D59 | Action origin | Tools call the panel's own functions with an origin (`canWork`, `via`); the ledger gains `via: 'agent_tool'` for tools only; the actor is the person chatting. | DECISIONS.md |
| D60 | Teammate vouch | Second approval type: shortlist of at most 5 teams of 25, re-run on send, excluding the subject, viewer, manager on file, manager approvers, callback agents, creator and the app; separation both ways; no demo exception; Reject denies. | DECISIONS.md |
| D61 | Coverage | Verified ÷ (verified + bypassed + monitored completions); "No data" at 0/0. | DECISIONS.md |
| D62 | Metrics rows | `metrics_daily` keyed by day, project, metric and source; site totals under '*'; demo checks never counted; live and demo never summed. | DECISIONS.md |
| D63 | Campaign radar | R1 to R4 run on check created, denied and caller number recorded; ids `{rule}:{bucket}`; R3 counts phrase ids; evidence is counts and check ids; a hit opens a security request through step 6's code. | DECISIONS.md |
| D64 | Lockdown | Off by default (4 hours); KVS state; open checks get +20 and the Critical floor through reconcile, budgeted in the radar, finished by the sweep; ended by the sweep; the raise stays. | DECISIONS.md |
| D65 | Demo history | 30 seeded days of `metrics_daily` rows under source 'demo' and two demo campaigns; one button loads, one removes; no personal data. | DECISIONS.md |
| D66 | Dashboard page | One `jira:globalPage` with UI Kit Tabs (Overview, Ledger, Campaigns); display condition ADMINISTER, and every call checked on the server; Verify chain moved here. | DECISIONS.md |
| D67 | Daily slot | Once-a-day work in the hourly sweep, marked by `sweep:daily:{day}` with a 2-day KVS TTL; no new scheduled trigger. Amended 15 Dec: marked only after all days are written. Amended again 15 Dec (Phase 3.1): three jobs, each with its own marker or state. | DECISIONS.md |
| D68 | Demo scenarios | As the admin: 8 fictional customers, directory rows with snapshots, four scenarios lockout first; demo only by the setup's KVS list; the owner-seat send as the app (`via: 'demo_setup'`); one button removes all but the accounts. Amended 15 Dec: a request it can't delete stays listed, with its check demo. | DECISIONS.md |
| D69 | Campaign novelty | A hit creates a campaign only if one of its check ids is in no evidence of the same rule's campaigns within the rule's window; counts return the newest checks first. | DECISIONS.md |
| D70 | Panel polls while open | The agent panel polls an open check on a request that isn't done, not only while a factor waits; same cadence, 10-minute cap restarted by any panel action; a Refresh button. | DECISIONS.md |
| D71 | Personal-data reporting | Every stored account id once a 7-day cycle, at most 90 a call, one call at a time, by a keyset merge over six SQL sources and the demo people; resumes across sweeps; 429 waits, 401/403 is consent missing; counts-only ledger entries. | DECISIONS.md |
| D72 | Closed-account erasure | Directory row and number deleted; manager links, check and factor subjects, approvers, senders and caller numbers cleared; the people ref unlinked ("Erased person"); the ledger never edited. Crash-safe through a KVS erasing list. | DECISIONS.md |
| D73 | Retention | Off by default; 365 days when on (90 to 3650); finished non-demo checks older than the cutoff purged in batches of 50 with their rows; ledger, people refs, metrics and campaigns kept; the classification marked purged; the gate blocks Resolve and passes Cancel on a purged request. | DECISIONS.md |
| D74 | Ledger export | Dashboard Ledger tab: one request or a seq range of at most 5,000, JSON (verifiable) or CSV (formula cells quoted), first delivered with FileCard and a copy box (amended 15 Dec); delivery moved to its own Custom UI page in D77; sealed by an `export.created` entry with a digest of the rows. | DECISIONS.md |
| D75 | Offline verifier | `scripts/verify-ledger.mjs`, no dependencies: row hashes, links, seq order, range bounds, the seal and the head anchor; exits 0 or 1 with the first bad seq. | DECISIONS.md |
| D76 | Demo raise reads the type's fields | Decided 15 Dec: the demo raise reads the request type's fields as the admin and sends the description only if the type lists it; otherwise Edit issue adds it before scoring; a refused raise names JSM's i18n key. | DECISIONS.md |
| D77 | Ledger export page; setup on Configure | Decided 16 Dec: the export moves to a Custom UI page (Download and Copy), the plain `jira:adminPage` entry "Countersign ledger export" in the Apps sidebar; setup becomes the `useAsConfig` Configure page (Administration, Connected apps). Minor version. | DECISIONS.md |
| D78 | Empty directory (amends D47) | While the directory is empty, a help center account scores +30; the green banner says the account isn't in the directory; setup warns when Enforce is on with an empty directory. No policy switch (roadmap). | DECISIONS.md |
| D79 | The reset comes after the gate | Setup says so and names the transitions that skip the gate; a safe Request Resolver runbook ships in setup and docs/RUNBOOK-request-resolver.md; PLAN.md and the video no longer say the gate stops Request Resolver. | DECISIONS.md |
| D80 | Validator stays storage-only (C2) | Batch 2 records a change of reporter and blocks from storage; a window of a few seconds is accepted. | DECISIONS.md |
| D81 | Proof lifetime | A proof lasts 72 hours (a setting, 1 to 720). After that the gate blocks, and the way forward is a new request. Every gate pass on a sensitive request is recorded. | DECISIONS.md |
| D82 | Reporter and type changes | Each change is recorded and marks the check; the gate blocks while the reporter isn't the verified person, or the sensitive type isn't the one agreed to. Changing it back unblocks. | DECISIONS.md |
| D83 | Sweep parts; gate last seen | Each part of the hourly sweep fails alone, and Status shows when each last ran. Turning Enforce on asks first and names the types whose gate was never seen. | DECISIONS.md |
| D84 | Typed reasons | The ledger keeps a reason's length; the text goes to an internal comment. Older rows stay as they are. | DECISIONS.md |
| D85 | What an export proves; where a ledger starts | The verifier says "Consistent", not "verified"; Check a seal compares it with this site's ledger; a new ledger starts with `ledger.started`. | DECISIONS.md |
| D86 | Two-person override | Off by default; an agent asks, another person who is a Jira admin approves in the panel; one pass for the asker, 30 minutes; never on denied, locked or bank-detail requests; the check stays unverified. Amends Q10 and D23-demo. | DECISIONS.md |
| D87 | Overrides: panel only | No action, skill or MCP tool asks for, approves or mentions a live override; a used one reads "never verified". | DECISIONS.md |
| D88 | Overrides: ended by a change | A reporter or type change, or a check that stops being open, ends it for good, even if undone. | DECISIONS.md |
| D89 | Overrides and the bypass sweep | Excused only for the first move into Done after the use; a later completion is judged afresh. | DECISIONS.md |
| D90 | Overrides: who is told | Security at the ask and after each step; the owner at the ask and after the use, and "This wasn't me" stays open to them; overrides lower the coverage. | DECISIONS.md |
| D91 | Overrides: sweep, runbook, upgrade | The sweep repairs and never opens the gate; the runbook leaves one transition ungated; reporting, erasure and retention wait for v012. | DECISIONS.md |

---

## 2026-12-17 (latest): submission documents (no code change)

`docs/PRODUCTION.md`, `docs/JUDGES.md` and `docs/FRESH-SITE-TEST.md` written; PLAN.md's write-up outline and Definition of done brought in line with what is built. What the docs settled:

- **Production logs** come from the developer console, not `forge logs`: https://developer.atlassian.com/platform/forge/environments-and-versions/
- **Encrypted variables** can't be passed as an argument since Forge CLI 16, aren't shared between environments, and need a deploy to take effect: https://developer.atlassian.com/platform/forge/cli-reference/variables-set/
- **Sharing** must be "Sharing", not "Sharing within organization". A licence or a Marketplace submission stops the installation link: https://developer.atlassian.com/platform/forge/distribute-your-apps/
- **One demo site per developer,** so the fresh-site test uses a normal cloud developer site (1 agent): https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/
- **Break-glass in JUDGES.md runs on the AI-agent request,** not on Dana's: journey 1 verifies Dana's request, and a verified one can't be overridden. Same rules, but this pairing hasn't run on a site.
- The other pages are listed at the end of PRODUCTION.md.

## 2026-12-17 (earlier): Phase 4, the two-person override (docs/BREAKGLASS-PLAN.md); D86 to D91; Q10 and D23-demo amended

Built as the plan you approved on 16 Dec, including 2b. No scope, permission, egress or module change. One migration, **v012** (the table `overrides`), so **press Run upgrade now right after the deploy**. C23's indexes, once pencilled in as v012, become v013. This section records what the plan left open; the plan has the rest.

**The rule: an override is an exception on record, never proof.** The check stays open and unverified, security hears every time, the real owner can still say no, and any doubt leaves the gate shut.

**D86: one exception, for one request (amends Q10: 30 minutes, not 60; never on a denied check).**
- Off by default. The switch needs a security project and is recorded in `policy.changed`. Turning it off stops an approved override at once.
- An agent asks, a Jira admin approves. The approver may not be the asker, the subject, the manager on file, the creator, the reporter, or anyone who sent or answered something on the check. Someone who was asked for an approval and hasn't answered took no part.
- Refused on denied, locked, withdrawn and bank-detail requests, after a reporter or type change, and when the same person was denied anything in the last 7 days.
- An owner check must have been out for 10 minutes. **It counts only if it was really sent, and one cancelled before the owner had 10 minutes doesn't count.** Otherwise sending and cancelling at once would defeat the wait.
- The gate opens last: `asked` to `approving`, then the ledger, then `approved`. A crash leaves it shut, and only the same admin's click can finish it.
- The validator compares the asker, subject, type, tier, marks and end time from app storage. It makes one more read, and only when an open check is about to be blocked. If its event can't be queued, an override is blocked; everything else passes as before.
- In Monitor nothing is blocked, so an override is never needed. A request that passes on one there counts as used.
- **2b (amends D23-demo):** on a demo check for an invented person, one Jira admin may ask and approve with no wait. An owner check must still have been sent. A real account in the owner's seat keeps every rule, and so does everyone when the list of invented people can't be read.
- **Order of refusals (amended 17 Dec, from BG-13):** first what nobody can override, then who is asking (the subject, the manager on file), and last the owner check and its 10 minutes. The panel used to tell the subject to wait, then offered the button, and the server refused. Now it disables the button with the real reason. The server still checks, and records it as `verify.self_refused` with its own ledger line, which is worked out when shown, so older entries read right too.
- Two ledger entries the plan didn't list: `override.failed` (an ask that was undone; its place is free again) and `override.not_allowed` (a refusal about who someone is, as D23's).

**D87: only the panel.** No action, skill or MCP tool asks for, approves or mentions a live override; the manifest test pins it. After use, Get verification status says "Completed by an override, never verified". The admin's review is its own call, so the panel's polling never asks Jira who is an admin.

**D88: a change ends it for good.** Any reporter or type event ends a live override before anything else in that job can fail, also if the change is undone. So does a check that stops being open. The sweep, the panel and the next ask catch an event that was lost.

**D89: what the bypass sweep excuses.** The sweep finds the overridden transition in Jira's history (within 5 minutes of the use, to the same status), then the first move into Done from there. Staying in Done is fine, Resolved to Closed included. A reopen and a second completion is judged afresh, and so is a request whose overridden transition Jira refused. Nothing is stored, so the sweep keeps watching.

**D90: who is told, and the owner's late "This wasn't me".**
- Security gets a request at the ask, then comments: approved or refused, used, used again (urgent), and the owner's "no" after the use (urgent). In a service project the comment is internal. In any other project that call fails, and Jira's own Add comment is used.
- The owner gets a public comment on the confirmation request they already have, at the ask and after the use. A failed one is sent again by the sweep. The approver sees when it hasn't arrived.
- Once an override was asked for, "This wasn't me" stays open to the owner after the check expired, was cancelled, was withdrawn or is done. This is C21's fix for these checks only.
- The dashboard's Overrides tile counts used ones. They also count as completed without verification, so coverage goes down. Demo ones never count.

**D91: the sweep, the runbook and the upgrade.**
- The sweep's new part, "Overrides", ends old ones, writes lost entries (marked late) and sends notices again. It never opens the gate.
- The runbook leaves the gate off "Execute reset" to "Reset done" only, because the first step uses the override up.
- Personal-data reporting, erasure and retention cover the new table, so they wait for v012. Setup says so.
- **Between the deploy and v012:** an open check gets its usual "not verified" message, verified ones pass, and no override can be asked for. Nothing else waits.

**Known limits**
- Editing the request's text after the approval isn't noticed, as with a verified check.
- A few seconds pass before a change is marked (D80), and before a use is recorded. A second pass in those seconds is possible; it is recorded as `override.reused` and security is told.
- An approver who loses admin rights within the 30 minutes isn't noticed (P9). The asker or any Jira admin can withdraw it.
- If Jira refuses the transition after the gate passed it, the override is spent. Ask again.
- A site that gates two steps needs an override for each.
- A lost event for a change to a type that isn't sensitive isn't caught, if the type is changed back before the next sweep.
- An admin with a second agent account can play both parts. Security and the owner still hear.

Tests: 97 files, 1,998 tests. The flows and the races run the real ask, approval, gate, consumer and sweep on an in-memory database. Mutation checks: 71 broken rules, all caught; one needed a better test first. SQLite isn't TiDB, so two simultaneous approvals still need a site test.

**Site run, 17 Dec, on 4.10.0 (TESTING.md, "Break-glass"):**
- Passed: the deploy and v012 (Database: Up to date), BG-1, BG-10 step 3 (ITH-101, the 7-day rule), BG-12, and BG-13 steps 1 to 3 and 5 (ITH-112, SEC-13; marked as a demo, Live Overrides 0).
- BG-13 step 4 was refused on the server, but the panel said to wait first and the wording was about verifying. Fixed under D86 (order of refusals); passed on 18 Dec on 4.12.0.
- Pending: BG-2 to BG-9, BG-10 steps 1 and 2, and BG-11. So the two-person path on a live request hasn't been seen on the site yet.

Pages relied on:
- Workflow validator (`user.accountId`; Preview): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/
- Versions (a migration alone is minor): https://developer.atlassian.com/platform/forge/versions/
- Forge SQL limits (one query per statement): https://developer.atlassian.com/platform/forge/limits-sql/
- Add comment (`write:jira-work`), Get status and Get my permissions (`read:jira-work`): https://developer.atlassian.com/cloud/jira/platform/rest/v3/
- Create request comment (`write:servicedesk-request`): https://developer.atlassian.com/cloud/jira/service-desk/rest/

---

## 2026-12-16: Audit C, batch 2 (docs/AUDIT-2026-12-16-C.md); D81 to D85; D32 closed

Fixes C1, C2, C32, C8, C10, C15, C18, C26 and C34. No scope, permission, egress or module change. One migration, v011 (two nullable columns on `checks`), so **press Run upgrade now right after the deploy**.

**D81 (C1; approved by you, 16 Dec): a proof lasts 72 hours, and an expired one needs a new request.**
- The age counts from the newest passed factor. At 72 hours it still passes; one millisecond later it doesn't. A time that is missing or can't be read counts as expired.
- It is a setting on the Configure page ("Proof lifetime", 1 to 720 hours), recorded in `policy.changed`. A change applies at once to checks already verified.
- **The path forward is a new request, not new proof on the same one.** Reusing an old request is the abuse C1 describes. New proof would also need a second round of factors on one check, which would reopen the limit of two owner checks. The expired request can still be cancelled.
- A verified panel shows "Proof valid until …". A blocked one shows a red banner with what to do, in place of "The request can be resolved". Get verification status answers "not verified" and "blocked", so Request Resolver isn't told to go on.
- Every pass on a sensitive request writes `gate.passed` with the validator's own time, so a second use of one check shows. Cancel passing a denied or withdrawn check keeps its own entry (audit B, F1).

**D82 (C2, C32; approved by you, 16 Dec; closes D32): a change after the proof blocks until it is undone.**
- **Reporter:** every change on a sensitive request writes `request.reporter_changed`, with people as refs. The check is marked while the reporter isn't the verified person, also while it is still open. D32's +15 isn't added: blocking is stronger.
- **Type:** a move to any other sensitive type blocks once someone has answered, also within one category. Nobody agreed to that type. If nobody has answered, the check moves to the new type; a waiting question is voided when the category changed, because its wording named the old action. The voided one still counts as one of the two.
- A move to a type that isn't sensitive keeps the gate as before (D14) and isn't blocked by this rule.
- **Order:** from an event, the mark is written first, then the ledger entry, so a failure in between leaves it blocked and the job is retried. The request is read again after the marks, because jobs can run late or out of order. A mark is cleared only if it is still the one that was read.
- The hourly sweep compares both on the open requests it reads: created in the last 7 days, at most 300 a project. For those, a lost event is caught within the hour.
- The validator reads only app storage (D80): one more statement, and only when a verified check is about to pass.

**Between the deploy and v011**

| Request | Enforce | Monitor |
| --- | --- | --- |
| Verified | Blocked: "Countersign is finishing a database upgrade…", which names **Run upgrade now** | Passes, logged as "would have blocked" |
| Not verified | Blocked with its usual message | As before |
| Not sensitive, or Cancel | As before | As before |

Setup shows "Upgrade pending" with **Run upgrade now**. The hourly job applies it too, so the wait is about an hour at most. Reporter and type jobs fail and are retried until then. After v011, open requests verified more than 72 hours ago are blocked as expired.

**D83 (C8, C10): the sweep's parts, and whether a gate is there.**
- Each part runs on its own. Open requests are searched one project at a time, so a deleted project costs only itself. Each part stores when it ran and whether it failed (`sweep:part:{name}`).
- Status lists them, with a warning when one failed or last ran over 3 hours ago. The bypass line says "none found. Last checked …", "not checked yet", or that the last check failed.
- Turning Enforce on always asks first: how many open requests it affects across all sensitive types, and which types' gate was never seen. A project that can't be searched makes the count "At least N".
- The verified gate's events store `gate:seen:{requestTypeId}`. Cancel's gate doesn't count. **After this deploy every type starts as "never seen"** until one of its requests is blocked or passed.

**D84 (C15; extends D56): typed reasons stay out of the ledger.** Cancelling an owner check, cancelling an approval or a vouch, and withdrawing store `reasonLength`. The text goes into an internal comment on the request. If that fails, the agent is told to add it. Rows written before this version keep their text, because the chain can't be edited; the Personal data section says so.

**D85 (C18, C34): what an export proves, and where a ledger starts.**
- The verifier prints "Consistent: …" and "NOT YET PROVEN AUTHENTIC. Anyone can rebuild a consistent file.", then the entry number and hash to check. The export page claims no more.
- **Check a seal** on the Ledger tab (approved by you, 16 Dec) answers whether this site's ledger holds that export entry. Read-only, admins only.
- A new ledger's first entry is `ledger.started`. Ledgers that already have entries don't get one. Verify says since when the ledger runs, and that an empty one has nothing to verify.
- Setup tells admins to export before uninstalling. Atlassian keeps the data for 28 days, and a recovery must be asked for within 21.

**C26:** with the gate on the Create transition, Jira sends no request id. The message now says that and what to move. It still refuses in Enforce, so the mistake shows at once.

**Known limits**
- A few seconds pass between a change and its mark (D80).
- If Jira never delivers the event for a request older than 7 days, or past the first 300 of its project, the change isn't caught (C20).
- A blocked check completed through a transition without the gate isn't reported as a bypass: its check still says verified. That needs the C7 and C31 rework.
- "Never seen" means no request of that type has asked the gate yet. A correct workflow nobody has used looks the same.

Tests: 95 files, 1,806 tests; the reporter and type attacks run through the real job, SQL and gate on an in-memory database. Mutation checks on C1, C2 and C32: 44 broken rules. 41 were caught at first; tests were added for two more. The last changes nothing: a monitored block never has a pass reason. The 5,000-entry export test was timing out on this machine before this batch too, so it now has 30 seconds.

Pages relied on:
- Workflow validator (its arguments): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/
- Hosted storage data lifecycle (28 and 21 days): https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/
- Async events (retries): https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/

---

## 2026-12-16: Audit C, batch 1 (docs/AUDIT-2026-12-16-C.md); D78, D79 and D80; D47, D68 and D77 amended

Built on the D77 tree. No scope, permission, egress, module or migration change, so it is a minor version with no **Run upgrade now**. The status of every finding is in "Audit C status" under Open items.

**D78 (C3, amends D47; decided by Ping, 16 Dec): an empty directory is not a free pass.**
- While the directory is empty, a requester with a help center account scores +30 ("not in the directory"). An Atlassian account still scores 0, as before.
- The account type comes from Jira's Get user (`accountType`; scope `read:jira-user`, already held), read only while the directory is empty. 404, or any type but `atlassian`, counts as a help center account. Any other failed read throws, so the queue retries (D44).
- The green banner says "This account isn't in your Countersign directory. ..." when the requester has no row at that moment. If the row can't be read, it claims nothing.
- The setup page warns when Enforce is on and the directory is empty.
- **Consequence to know:** such a request is Elevated and needs two kinds of proof, so it normally can't be verified until the person is imported.
- **Roadmap:** a policy switch for sites whose staff use help center accounts. Not built.

**D79 (C39, with C4's warning; decided by Ping, 16 Dec): the reset itself must come after the gate.**
- Countersign holds the request, not the account. Atlassian's sample runbook resets at step 3 and changes the status at step 6, so a gate on Resolve alone is asked too late.
- The setup page now says so, and says which transitions Jira never asks the gate about: customer transitions, approval steps and development triggers. It also says to put the gate on every workflow of the project.
- A safe runbook ships on the setup page and in `docs/RUNBOOK-request-resolver.md`: ask for "Execute reset" first, stop if the status can't change, and let an Automation rule do the reset. A test keeps the two word for word the same.
- Step 2 tags the assignee, "or the support team if you are the assignee", because Request Resolver assigns the request to itself in autonomous mode.
- **Not tested on a site:** the runbook is written from Atlassian's documentation.
- PLAN.md and the video plan no longer say the gate stops Request Resolver's reset. The opening is "Atlassian's runbook resets at step 3. Ours asks Countersign first."

**D80 (C2; decided by Ping, 16 Dec): the validator stays storage-only.**
- It won't read the reporter from Jira. The fix (batch 2) records every change of reporter as it happens and blocks from storage.
- Accepted: a window of a few seconds between the change and its record.

**The other fixes**
- **C38:** the migration consumer retries every 10 seconds for 3 minutes, so a fresh install outlasts the limit of 25 schema requests a minute.
- **C33:** sensitive types Jira no longer shows are kept and listed under "No longer in Jira", each with **Remove**. A service project that doesn't answer is shown as "couldn't be read", not as gone. An unchanged confirmation type or security destination that has disappeared no longer blocks a save. A newly chosen one must still exist.
- **C5:** a security request found by label counts only if this app created it in the security project. The search asks for both, and each result is checked again. If the app's own account can't be read, it throws and the response is retried. The radar uses the same search.
- **C9:** one list, `DENIAL_EVENTS` in `src/core/types.ts`, now serves the metrics, radar, repair and reconcile code. The copies lacked `teammate.rejected`.
- **C16:** the ledger entry is written before the new settings go live. If it can't be written, nothing is saved and the admin is told to wait a minute and save again.
- **C11:** a write tool refuses when the request named isn't the one that is open. A malformed name refuses too. A read answers for the named request.
- **C12 (amends D23-demo and D68):** one person may play every part only on a demo check in one of the eight invented people's names. If that list can't be read, the usual rules apply. On a request that isn't a demo one, a directory row the demo loader wrote counts as set today (D41, D42, D48).
- **C13 (amends D68):** Remove demo data restores or deletes a row only if it is still the demo's; any other is counted as "left as imported". The rows go first, under the import lock, so nothing is removed while an import runs. Loading again takes a fresh snapshot of a row that has been imported since.
- **Section 12:** the `countersign-diagnostics` action, its line in the agent and its code are deleted. P7, P11, P13 and P14 stay: each refuses on the server unless the environment is development, and an unreadable environment counts as not development.
- **Polish:** the export page shows its title once and has the Settings line; setup has an accurate subtitle; the revealed number is grouped for reading (+1 202 555 0101).

**Where setup is now (seen on the site, 16 Dec).** Jira's Manage apps says app management moved to Administration. The Configure link is at admin.atlassian.com, Connected apps, countersign, the ⋯ menu, Configure. `SETUP_PAGE_NAME` is now "Countersign's Configure page (Administration, Connected apps)". The page's own address is unchanged.

**Known limits**
- **C5:** if the security project is also the service desk's project, someone could put the label on another request the app created there. Use a separate security project.
- **C16:** if the function stops between the ledger entry and the save, the ledger names a version that never went live. The next save uses a newer version.
- **C12:** while the demo is loaded, a real request from someone in a demo row (you, or the owner seat) scores +30 for the manager and +30 for the number.

Tests: 91 files, 1,710 tests. Mutation checks on C3, C5, C11, C12 and C13: 34 broken rules, all caught.

Pages relied on:
- Bridge router (`router.navigate` with a relative address): https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/router/
- Bridge view (`view.getContext`): https://developer.atlassian.com/platform/forge/custom-ui-bridge/view/ (`environmentId` is typed in @forge/bridge, but the page doesn't list it; without it the line is plain text)
- Jira Get user (`accountType`): https://developer.atlassian.com/cloud/jira/platform/rest/v3/
- Sample runbook, password reset: https://support.atlassian.com/jira-service-management-cloud/docs/sample-runbook-password-reset/

---

## 2026-12-16: D77, the ledger export on its own Custom UI page, and setup on Configure

**Site findings (15 and 16 Dec).** UI Kit couldn't deliver the export as a file:
- FileCard's download did nothing with a Blob (4.3.0) or a `Promise<Blob>` (4.4.0). See the D74 amendment.
- The UI Kit Copy button fell back to the manual message: the clipboard call isn't available to UI Kit code.

EX-1 passed only through the read-only copy box.

**D77 (decided by Ping, 16 Dec): the export moves to its own Custom UI page.**
- A Custom UI frame has the `allow-downloads` sandbox attribute (via a user gesture) and the `clipboard-write` feature policy (Custom UI iframe page).
- This is Ping's exception to the project's stack rule, for this page only. Every other interface stays UI Kit.

**Module, and setup moving to Configure (Ping chose both on 16 Dec, after the options were set out):**
- The jira:adminPage validation rules allow one entry without `useAsConfig`/`useAsGetStarted` and one entry with either, so a second plain admin page isn't possible.
- `jira:globalPage` allows one entry per app (the manifest guide), and the dashboard holds it.
- The bridge `Modal` is Custom UI only. The UI Kit `Frame`'s iframe permissions aren't documented. `global:fullPage` is Preview and has no display conditions.
- Judges will click **Configure** (at admin.atlassian.com, Connected apps, countersign, the ⋯ menu, since 16 Dec; it was Manage apps), so it must open setup. **Setup** (`setup`, UI Kit, unchanged otherwise) got `useAsConfig: true`.
  - Its address is now `/jira/settings/apps/configure/{appId}/{envId}`.
  - The doc says a `useAsConfig` entry isn't shown in the sidebar.
- The plain entry is **Countersign ledger export** (`ledger-export`, Custom UI, `dashboard-resolver`, `hasGlobalPermission: ADMINISTER` like the dashboard). Its address is `/jira/settings/apps/{appId}/{envId}`.
  - The title names the app, so the sidebar item stands out among other apps.
  - The old setup address now opens the export page.
- **Reachability:**
  - Setup is reached through Configure (admin.atlassian.com, Connected apps, countersign, the ⋯ menu), and from the dashboard's top line, "Settings: open Countersign's Configure page.", a link.
  - The export page is reached through the sidebar, the dashboard's Ledger tab ("Export the ledger as a file on the Countersign ledger export page.") and a line on setup.
- **Building the links.** `useProductContext` gives `environmentId` (the `FullContext` type in @forge/bridge 7.4.0) but no app id.
  - The links use `APP_UUID` in `src/core/adminPages.ts`. A test keeps it equal to `manifest.yml`'s `app.id`.
  - Before the context loads, the text shows without a link.
  - `router.navigate` documents the plain admin page address only, so it wasn't used for Configure.
- **Message wording.** Every in-product message that named "the Countersign admin page" now names `SETUP_PAGE_NAME`, "Countersign's Configure page (Administration, Connected apps)" (reworded the same day, when Jira moved app management):
  - manager and callback directory messages;
  - Run upgrade now (gate, panel);
  - security project;
  - lockdown;
  - confirmation request type;
  - the agent panel's not-set-up line.

  Comments and PLAN.md keep "admin page" as the spec's name for setup.

**The page** (`static/ledger-export`: Vite 8 and React 18, built with `npm run build:ledger-export` into `static/ledger-export/build`, which isn't committed). It works like the old card:
- one request, or a range of at most 5,000; JSON or CSV;
- **Prepare export** with a progress bar;
- "N entries. Sealed as entry #S (hash …).", the cap note, and the JSON verify hint or the CSV note.

No backend change: `exportStart`, `exportPage` and `exportSeal` and the core builders are reused, and each call still passes `asAdmin`.

- **Download** builds a Blob of exactly `file.text`, typed `application/json` or `text/csv`. It clicks a hidden `<a download={fileName}>` inside the click handler and revokes the address after 60 s.
- **Copy** calls `navigator.clipboard.writeText` before any await.
  - On success it shows "Copied. Paste it into a file named {fileName}." for 5 s.
  - When the API is missing, or the call rejects or throws, it shows "Copy failed: use Download." and logs only `Export copy failed`.
- **Theming.** `view.theme.enable()` runs first. `styles.css` uses only `--ds-*` design tokens, each with its light value as a fallback; `color-scheme` follows `html[data-color-mode]`. There are no style attributes and no CSS-in-JS.
- **No inline code.** The build has external script and CSS only: `base: './'`, no module-preload polyfill, nothing inlined.
- **Removed:** `exportDownload`, `fileBytes`, the copy box and the UI Kit Copy helpers, with their tests. `errorText` moved to `src/ui/shared/errors.ts` (re-exported by `call.ts`), because @forge/bridge throws when imported outside a Forge page.

**Version: minor.**
- The versions page lists scopes, egress and CSP (`permissions.content`) options, web triggers, providers, remotes and licensing as major changes. Adding a module and a resource, and `useAsConfig`, aren't on that list.
- `permissions` is unchanged.
- The manifest passes `@forge/manifest` 13.9.1's `validate()` once the existing `app.rovo` key, which that older local schema doesn't know, is set aside. `forge lint` still needs to run where the CLI is logged in.

**Risk to watch on the site.**
- `view.theme.enable()` adds `<style data-theme>` to the page. The theming page documents it for Custom UI with no CSP note, so no CSP change was made.
- If the browser console shows a CSP block on it, the page still reads in light colours. The only fix would be `permissions.content.styles: unsafe-inline`, which is a major version, so stop and decide first.

**forge eligibility:** nothing here should change it. There's no egress, no remote and no `permissions.external`. All assets are bundled with the app; the URLs in the built JS are library strings (XML namespaces, error links), not fetches.

Tests:
- Download: name, type, exact text, one click, revoke.
- Copy: success, a missing API, a rejection or throw, and a log that never holds the text (M).
- `runExport`: paging then sealing, empty, a failure at each call, and a row-count mismatch (M).
- EX-5 offline: the downloaded file and the copied text each pass `scripts/verify-ledger.mjs`.
- The admin-page layout and `APP_UUID` against the manifest.
- The page's entry reaches no Node built-in or server-only Forge package.

Pages relied on:
- Custom UI iframe (sandbox `allow-downloads`, `clipboard-write`): https://developer.atlassian.com/platform/forge/custom-ui/iframe/
- Design tokens and theming (`view.theme.enable`, `--ds-*` in CSS): https://developer.atlassian.com/platform/forge/design-tokens-and-theming/ and the `atlassian-design-tokens` MCP guide
- Jira admin page (validation rules, Configure page URL, not in the sidebar, subpages Custom UI only): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-admin-page/
- Jira global page (one per app; the `forge-app-manifest-guide` placement notes): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-global-page/
- Manifest guide (a Custom UI resource is a directory, no `render`): `forge-app-manifest-guide`
- Custom UI (relative asset paths, default CSP): https://developer.atlassian.com/platform/forge/extend-ui-with-custom-options/
- Bridge Modal (Custom UI only): https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/modal/
- Bridge router (`module` target, admin page address): https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/router/
- useProductContext (no app id): https://developer.atlassian.com/platform/forge/ui-kit/hooks/use-product-context/
- Link (relative `href`): https://developer.atlassian.com/platform/forge/ui-kit/components/link/
- Display conditions: https://developer.atlassian.com/platform/forge/manifest-reference/display-conditions/
- Versions (major vs minor): https://developer.atlassian.com/platform/forge/versions/
- Runs on Atlassian: https://developer.atlassian.com/platform/forge/runs-on-atlassian/

---

## 2026-12-15: D74 amended (the export's copy box) and more 15 Dec site results

**Site finding (15 Dec, EX-1).** FileCard's download icon did nothing on the development site: no download and no console output, on 4.3.0 (a Blob returned synchronously) and on 4.4.0 (a `Promise<Blob>`). An EAP thread reports the same ("I could not make the Blob part work"); that is another developer's report, not verified by us.

**D74 amended (decided by Ping, 15 Dec): keep the FileCard, and add a copy box.**
- Under the card, a read-only, monospaced TextArea labelled "Select all (Ctrl+A) and copy" holds the export's text. Above it: "If the download doesn't start, copy this text into a file named {fileName}, then verify it with node scripts/verify-ledger.mjs {fileName}."; for CSV, without the verify part. UI Kit has no copy button: CodeBlock has no copy prop, and no copy component is listed (`get-ui-kit-component-reference`, `list-ui-kit-components`).
- The box holds `file.text`, the same string `exportDownload` builds the Blob from (`copyBox` in `src/core/ledgerExport.ts`; a test compares the two for JSON and CSV). A browser may change CSV's CRLF line breaks on copy; spreadsheets accept either, and the verifier parses the JSON, so whitespace doesn't matter to it.
- No UI Kit prop or render size limit is documented, so the box is capped at 1 MiB (UTF-8 bytes, as the card counts size). A larger export shows "This export is too large to show. Export a smaller range." instead (tested at the boundary).
- UI only: no scope, module, manifest or resolver change.
- **Copy button (Ping, 16 Dec).** Above the box, **Copy** calls `navigator.clipboard.writeText` with the box's text (`copyExportText`). Success shows "Copied. Paste it into a file named {fileName}." for 5 seconds. A missing API or a rejected call shows "Copy isn't available here: click in the box, press Ctrl+A, then Ctrl+C." and logs only `Export copy failed`, never the text or the error. No UI Kit page mentions the clipboard; the Custom UI iframe page lists `clipboard-write` among its feature policies, but UI Kit app code runs without DOM access, so the button may fail there.
- EX-1 passed (15 Dec, 4.4.x) through the copy box: 628 entries verified, range 1-628, sealed as #629.

**More site results, 15 Dec** (details in TESTING.md):
- D-1 step 2 passed: as Olivia, the dashboard URL shows Jira's 404 page and Apps has no Countersign item. The display condition hides the page, so "Only Jira admins…" can't be reached from the site; unit tests cover the server check.
- RT-2 steps 1 to 6 passed on ITH-110 (D73 on the site); step 7 pending. The panel needed Refresh to show the purge (polling stops once verified, D70). The purged panel hides Ask Countersign, so the agent was picked in Rovo chat (open item 34).
- Passed: RL-1 (R4 on 14 and 15 Dec; later denials made no second R4), RL-5, F-3 (`Campaign links` R4:20802 linked=7, R1:499254 linked=3) and P3-L. "Radar suppressed" never appeared on the site; D69's suppression is covered by unit tests only.

Pages relied on:
- FileCard (`onDownload: () => void | Promise<Blob>`): https://developer.atlassian.com/platform/forge/ui-kit/components/file-card/
- TextArea (`isReadOnly`, `isMonospaced`, `maxHeight`, `resize`): https://developer.atlassian.com/platform/forge/ui-kit/components/text-area/
- CodeBlock (no copy prop): https://developer.atlassian.com/platform/forge/ui-kit/components/code-block/
- Button (`onClick`, `iconBefore="copy"`): https://developer.atlassian.com/platform/forge/ui-kit/components/button/
- Custom UI iframe (`clipboard-write` feature policy): https://developer.atlassian.com/platform/forge/custom-ui/iframe/
- EAP thread, as reported by another developer, not verified by us: https://community.developer.atlassian.com/t/eap-object-storage-and-file-related-components/97455

---

## 2026-12-15: DS-1 fix (D76, decided) and the 15 Dec site results

**Site finding (15 Dec, DS-1).** **Load demo scenarios** failed on 4.2.x with "Raise demo request failed: HTTP 400 (1 message)". ITH's mapped "Reset password or MFA" type (service desk 14, request type 330) lists only `summary` in `GET /rest/servicedeskapi/servicedesk/14/requesttype/330/field`. `raiseRequestAsUser` always sent `description`, and JSM refuses a field the request type doesn't have. Owner checks and manager approvals never hit this, because `postConfirmationRequest` already read the type's fields; the demo raise didn't.

**D76 (decided by Ping, 15 Dec; deployed as 4.3.0): the demo raise sends only the fields the type has.**
- `raiseRequestAsUser` first reads the type's fields as the admin who clicks (Get request type fields, `read:servicedesk-request`). Summary is always sent; the description only if the type lists it; any other required text field gets "Raised by the Countersign demo setup.". If the read fails (not 200, a body that isn't the field list, or an error), it sends summary only and logs `Request type fields not read status=<status>`. It returns whether the description went into the raise.
- The rule is one pure function, `requestFieldValues` in `src/core/jsm.ts`, which `postConfirmationRequest` now uses too. Its output for owner checks and manager approvals is unchanged (summary, plus the neutral sentence in required text fields). One difference: a field read that throws or returns an unreadable body now raises with summary only, where before the raise failed.
- When the description wasn't sent, the setup adds it after listing the demo issue and before assess, as the admin, with Edit issue (`PUT /rest/api/3/issue/{key}`, `write:jira-work`, the description as ADF from `paragraphsToAdf`). Edit issue doesn't check screen configuration, so it only needs the description field on the issue type's field configuration, not on the request form. A failed edit (any status but 204 or 200, or an error) is logged with its status only (`Demo description not set status=<status>`); the scenario is still created, and its message ends "The scenario text could not be added to the request, so its cue signals are missing." in a warning. The run line `Demo scenario created scenario= issue= text=raised|edited|missing` says which path ran.
- The edit fires `avi:jira:updated:issue`, which the trigger ignores (no reporter or request type item), so it causes no second assessment.
- A refused raise names JSM's i18n key, read with `readJsmError`'s `i18nKey` only (never the message text, which can carry display names): "Raise demo request failed: HTTP 400 (1 message; key=…)". `summariseHttp` and `JiraError` take extra parts the caller has already made safe.
- **No scope or manifest change.** Both calls are covered by scopes already held (`read:servicedesk-request`, `write:jira-work`), checked with the Forge MCP scope tool.
- **Known race, not fixed.** The `avi:jira:created:issue` trigger queues its own assessment of the new request. If that job runs before the edit lands (the edit is the next call after the raise, so it normally wins), the check is scored from the summary alone, the setup's assess finds the check and stops, and the cue signals are missing although the log says `text=edited`. Before D76 this race was harmless, because the raise carried the text. Not seen on the site: ITH-105 and ITH-107 were scored with their edited text.

**Site results, 15 Dec** (details in TESTING.md; DS on 4.3.0):
- Passed: the F-series on ITH-99 (the panel showed changes after 25 to 35 s, not ~5 s); PD-1 to PD-3 (D71 and D72 on the site: cycle 2 reported 5, 1 closed, 1 erased; next cycle on or after 22 Dec); RT-1; RL-2 to RL-4; DH-1 to DH-3; D-3; DS-1 to DS-7 (all four scenarios logged `text=edited`).
- SEC-9 (R4), created at ITH-99's creation, is correct under D69.
- The Campaigns tab shows the end time of the sweep that ended a lockdown ("Ended 02:16:00 PM"), not the expiry time.
- Phase 4 nits are open items 28 to 33.

Pages relied on:
- JSM REST API, Get request type fields (`read:servicedesk-request`; `requestTypeFields` with `fieldId`, `required`, `jiraSchema.type`): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/
- Jira REST API, Edit issue (`write:jira-work`; description takes ADF; no screen check; 204): https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/

---

## 2026-12-15: Phase 3.1, personal-data reporting, retention and ledger export; D71 to D75; D67 amended

Built from the Phase 3.1 plan as approved on 15 Dec with Ping's four amendments: no `ref_uses` index (people refs stay), Q5 option (a), CSV formula escaping, and the gate's purged read only on the no-check path. No scope, module or manifest change, so this is a minor version; migration v010 is the only schema change. Nothing is deployed; the site checks are PD-1 to PD-4, RT-1 to RT-4 and EX-1 to EX-4 in TESTING.md, all "site run pending".

**D71: personal-data reporting.** The Forge helper `privacy.reportPersonalData` sends every slice of 90 at once, in parallel, and rejects with the raw response on anything but 200 or 204, so Countersign calls it with at most 90 accounts, one call at a time. Sources, each read as a keyset page (`WHERE col > ? GROUP BY col ORDER BY col LIMIT 90`, with the oldest time per id): `people_refs.account_id`, `directory.account_id`, `directory.manager_account_id`, `checks.subject_account_id` (all checks, Q1), `factors.approver_account_id`, `factors.sent_by_account_id` (v010 indexes both), plus KVS `demo:people` and `demo:seat`. A factor's subject is always its check's subject, so it isn't a source. Each run merges the sources' pages and reports the 90 smallest ids after a cursor; a source's page is limited to 90, so the 90 smallest of the union never skip an id. TiDB's `utf8mb4_bin` orders by bytes, which is JavaScript's order for these ASCII ids (tested with mixed case). Skipped: `unknown`, `ref:` values, Countersign's own account and anything that isn't 1 to 128 of `[A-Za-z0-9:_-]`. `updatedAt` is the `privacy_refreshed` time if the account was answered "updated", otherwise the oldest stored time (2020-01-01 for the demo people, whose KVS entries carry none). Pacing: a cycle starts when none finished in the last 7 days (KVS `privacy:cycle`); an unfinished one continues in every sweep, at most 20 calls or 3 minutes and always inside the sweep's budget; the next cycle starts 7 days after the last finished, so no account is reported more often. The `Cycle-Period` header isn't readable through the helper, so the 7-day default is used (Q6). A 429 stores `Retry-After` (via `describeRejection`, default 1 hour) and the same batch is resent after it; a 401 or 403 stores `consent_missing` and waits a day; any other error is retried next sweep. "updated" is recorded in `privacy_refreshed` (Countersign keeps no profile data to refetch). Only answers for ids asked about count, and "closed" wins over "updated". `privacy.reported` (once per sweep that reported: cycle, accounts, calls, closed, updated, finished) and `privacy.erased` carry counts only, with no actor; logs carry states and counts. The admin page's Personal data section shows the state, the last run, the cycle's counts and the next run. Development only: P13 seeds Atlassian's published closed test account (`5be24ba3f91c106033269289`) as a directory row and a people ref, and "Start a cycle now" skips the 7-day wait for PD-2; the guide asks apps to test the closed case only with that account.

**D72: closed-account erasure.** The id goes on KVS `privacy:erasing` first; a sweep finishes any listed erasure before reporting anything, and the list is cleared only after `privacy.erased` is written. `eraseAccount` runs nine idempotent statements in an order that is safe to stop anywhere: caller numbers and factor subjects of the person's checks (through a subquery on the check subject, so before it), factor approvers and senders, check subjects, directory manager links, the directory row (number included), the people ref (`account_id` NULL, `erased_at_ms` set) and the `privacy_refreshed` row. KVS demo lists drop the id. A closed person's open check stays blocked with no recorded requester (Q4); a waiting factor with no approver can't be answered and expires through reconcile; an owner check with no subject refuses its code ("This owner check's requester account was closed…"). The ledger is never edited: the chain verifies and the ref reads "Erased person" (M). Callback reveal keys (`callback-reveal:*`) can't be listed by account and expire with their 2-hour TTL.

**D73: retention.** `policy.retention {enabled, days}`: off by default, 365 days when turned on (Q7; PCI DSS 10.5.1 asks for 12 months), whole days from 90 to 3650; an invalid value is refused on save. Turning it on or lowering the days previews the count in a Modal ("Purge old finished checks?"). Candidates: status verified, denied or withdrawn (`locked` isn't finished), not demo, created and updated strictly before the cutoff (M). Per batch of 50: KVS `retention:pending`, mark the classifications `purged_at_ms` (inserting one from the check if missing), a guarded DELETE (a check reopened meanwhile is kept and unmarked), then signals, factors, caller numbers, cues and the impersonation KVS keys (only for checks with an `impersonation.started` entry), then `retention.purged`, then clear the pending record. A pending batch is finished first, even after retention is turned off. At most 20 batches or 3 minutes a sweep; `sweep:retention:{day}` (2-day TTL) once nothing is left. **People refs stay (amendment 1):** retention deletes check rows only; refs are pseudonymous, the ledger is kept, and closed accounts are erased by D72. Erasing refs used only by purged checks (a `ref_uses` index) is a later option. **Kept:** the ledger, people refs, `metrics_daily`, campaigns and the classification. The rollup reads `checks` but recomputes at most the last 8 days, and a purge needs 90 days without a change, so stored days never change; P14, which ignores age, can lower a recent day (RT-4). **Deviation from the plan:** `retention.purged` also records `skipped` and `checkIds` (Countersign's own uuids, not personal data), so an auditor can see which checks went. Without the purged classification, the sweep's `listMappedWithoutCheck` would recreate a check, so it and `assessRequest` skip purged rows (M); the sweep's list retries without the filter before v010. **The gate (amendment 4):** only when storage holds no check and a mapped classification does the validator read `classifications.purged_at_ms` (app storage, no Jira call); a purged request blocks Resolve with "Countersign's record of {key} was purged under the retention policy, so it can't be completed. Raise a new request." and passes Cancel. A missing column (before v010) means not purged; any other error fails closed. A request with a check never reads the column (M). The panel, get-status and the Ledger search show the purged state. Development only: P14 purges one finished check by key through the same batch, ignoring age (Q8).

**D74: ledger export.** Dashboard, Ledger tab, admins only (each call through `asAdmin`, M). One request (its key; works for a purged request) or a seq range of at most 5,000 (default: the newest 5,000); JSON or CSV. `exportStart` fixes `toSeq` at the head, so rows written later never enter; a request export stops at a whole row once it reaches 5,000 entries and says so. `exportPage` reads 500 rows a page by seq. The browser sends the spec back with each page and the seal, and the server re-checks it every time (shape, bounds, the key re-resolved to its issue id), so a changed spec is refused. `exportSeal` re-reads the rows and appends `export.created` with kind, request, issue ids, bounds, row count, format, `digest` = SHA-256 of the row hashes joined by `\n`, and the KVS head anchor (D28). An empty export writes nothing. The file is built in the browser and delivered by FileCard: `onDownload` returns a `Promise<Blob>` (`exportDownload`), which the page says the card downloads as `fileName`, so there is no web trigger, no egress and no scope. **Amended 15 Dec (EX-1):** the download did nothing on the site, with a Blob (4.3.0) or a `Promise<Blob>` (4.4.0), so a copy box sits under the card (see the 15 Dec amendment above). The doc page types `onDownload` as `() => void | Promise<Blob>`; the installed `@atlaskit/forge-react-types` 2.13.0 also allows a plain Blob. JSON rows hold exactly the hashed fields plus `hash`; CSV uses the column names with `data` as canonical JSON and the seal as the last row. **CSV formula escaping (amendment 3):** a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so a spreadsheet can't run it; JSON keeps values unchanged, since it is the verifiable format (M). People stay opaque refs. `canonicalJson` moved to `src/core/canonicalJson.ts`, so the dashboard bundle doesn't pull in Node crypto (the UI bundle test passes).

**D75: the offline verifier.** `node scripts/verify-ledger.mjs <file>`, Node only (`node:crypto`, `node:fs`). It checks each row's shape and hash, strictly increasing seq, and for a range consecutive seqs from `fromSeq` to `toSeq`, each `prevHash` the previous row's hash, and the genesis hash at seq 1; for a request, that every row is the request's. Then the seal: its hash, `export.created`, bounds and request, row count, digest, and that it comes after the rows; and, when the export reaches the head anchor's seq, that the row there matches it. It exits 0 with the row count and the seal's seq and hash (to compare with the live ledger), or 1 with the first bad seq and the reason. A changed, removed or reordered row, an edited seal, a wrong genesis or a wrong head each fail (M, 9 mutants of the verifier killed).

**Q5, option (a) (amendment 2).** `storedActor` is unchanged: making it fail without `people_refs` would break ledger writes in the first minutes of a fresh install, before migrations run, and the 19 Dec fresh-site test depends on that window. **Known limitation:** ledger rows written before v004 (D39) hold raw account ids; they can't be erased without breaking the chain, they are not reported, and exports include them as stored. Only the development site has such rows.

**D67 amended: three daily jobs.** The once-a-day work in the hourly sweep now holds the rollup week (`sweep:daily:{day}`), then personal-data reporting (`privacy:cycle`), then retention (`sweep:retention:{day}`), each with its own marker or state and its own try/catch, inside the sweep's 10-minute budget, so a backlog or error in one never holds back the others. The sweep log adds `privacy= reported= erased= retention= purged=`.

**Migration v010** (`PHASE31_MIGRATION`): `privacy_refreshed`, `classifications.purged_at_ms`, an index on `classifications.issue_key`, `factors.subject_account_id` nullable, and indexes on `factors (approver_account_id, created_at_ms)` and `(sent_by_account_id, created_at_ms)`. Reporting and retention wait for it, and until it runs the admin page says "Reporting starts after the database upgrade (v010) has run." and the same for retention. Export doesn't need it: its purged lookup treats the missing column as not purged.

Pages relied on:
- https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/ (`reportPersonalData`, statuses closed and updated)
- https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/ (90 accounts a request, 7-day cycle, `updatedAt`, 429 and Retry-After, the test accounts)
- https://developer.atlassian.com/platform/forge/limits-sql/ (SELECT 5 s, DML 10 s, 4 MiB responses, 25 DDL a minute)
- https://developer.atlassian.com/platform/forge/storage-reference/sql-query-policy/ (one statement per call, no transactions)
- https://developer.atlassian.com/platform/forge/limits-invocation/ (5 MB responses, 25 s for a resolver)
- https://developer.atlassian.com/platform/forge/ui-kit/components/file-card/ (`onDownload` returning a `Promise<Blob>` should download it with `fileName`; on the dev site neither a Blob nor a `Promise<Blob>` did, EX-1)
- https://developer.atlassian.com/platform/forge/ui-kit/components/radio-group/, .../progress-bar/, .../textfield/, .../modal/, .../checkbox/, .../lozenge/
- https://developer.atlassian.com/platform/forge/versions/ (resolvers, migrations and UI are minor)

---

## 2026-12-15: fixes after the 14 Dec Phase 3 site run; D69, D70; D67 and D68 amended

**D69: campaign novelty.** Campaign ids are `{rule}:{floor(now/bucket)}`, but each rule's window slides. After a bucket boundary (each hour for R1, 00:00 UTC for R2 to R4) the same checks are still in the window, so the next event made a new campaign from the same evidence: a second `campaigns` row, a second security request and, with lockdown on, a new lockdown from old evidence. On our site R4 fired at 16:28 UTC on 14 Dec and would have fired again on the first event after 00:00 UTC on 15 Dec. Now a hit creates a campaign only if at least one of its check ids is in none of the evidence of the live campaigns of the same rule created within that rule's window (`hasNewChecks`); with no such campaign it is new. A suppressed hit writes nothing, starts no lockdown and opens no request; the log says `Radar suppressed rule= campaign= reason=no_new_checks`, and the run line counts `suppressed=`. Evidence keeps at most 10 ids, so every count returns the newest checks first: R2 and R4 had no ORDER BY and now group by check and order by the newest entry (`MAX(created_at_ms)`, since MySQL refuses ORDER BY on an unselected column with DISTINCT). A campaign older than the window no longer suppresses, and demo campaigns never do. INSERT IGNORE still makes one campaign per bucket. Also (item 3): a campaign's security request that was created now (not reused) is linked "Relates" to each listed request, best effort and tried once, as step 6's link step; the log has counts only (`Campaign links campaign= linked= failed=`).

**D70: the agent panel polls while the check is open.** Changes made outside the panel (the Rovo agent's start-check or report-impersonation, an answer in the help center while nothing waited) didn't show until a reload (J3 on 14 Dec). The panel now polls while scoring or the upgrade is pending, while a factor waits or the response runs, and also while the check is open on a request that isn't done (`shouldPoll`). Verified, denied, locked or withdrawn checks and done requests stop it. Same cadence (5 s for a minute, then 15 s) and the same 10-minute cap; any action in the panel, Try again and the new **Refresh** button start the 10 minutes again. UI Kit `Button` has no link appearance, so Refresh is a compact subtle button with the refresh icon. The cost is bounded: at most about 50 panel loads per opened panel per 10 minutes.

**D67 amended: the daily slot is marked after the work.** The slot was claimed before the budgeted loop, so a sweep its budget stopped early never recomputed days 2 to 7 that day. Now a sweep reads `sweep:daily:{day}`; while it is absent the sweep recomputes the week, and it writes the key (same 2-day TTL, `setIfAbsent`) only after all eight days are written. A sweep stopped early leaves the key absent and the next sweep does the week again; rows are REPLACEd, so two sweeps doing it are harmless. An unreadable key means today and yesterday only. The sweep log adds `dailyDone=`.

**D68 amended: removal keeps what it couldn't delete.** If a scenario request can't be deleted, it stays in KVS `demo:issues` and its check stays demo with all its rows, and its confirmation request is left with it; only the checks of deleted requests (or of no listed request) are deleted (M). The owner seat is cleared only when nothing is kept. Snapshots are restored either way. The reply lists what wasn't deleted; a later Remove finishes it (a request deleted by hand answers 404, which counts as deleted). The ledger's `demo.removed` adds `scenariosKept`.

**Wording (items 2 and 4).** The owner check is answered by the account owner, never "the caller": the agent prompt, the skill, `start-check`'s description (253 characters) and the tools' next-step texts now say the check goes to the account owner's help center and a genuine caller (the owner) reads you the code. A teammate asked to vouch now reads "You're on a team with {name}, so the help desk asked you to vouch for them." before the shared question; the manager's wording is unchanged. A section's success message ("Vouch request sent", "Owner check sent", "Manager approval sent") goes once its factor is no longer waiting, and a revealed callback number is cleared once the callback is no longer offered.

Pages relied on:
- https://developer.atlassian.com/platform/forge/ui-kit/components/button/ (appearances: no link; `spacing`, `iconBefore`)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/ (Create issue link, as in D56)

---

## 2026-12-14: Phase 3 built; D57 amended; D58 to D68

The plan is `docs/PHASE3-PLAN.md` as approved on 14 Dec with Ping's amendments (its dates are void). These entries record the choices the plan left open. Nothing is deployed yet; the site checks are the "site run pending" scripts in TESTING.md.

**D57 amended (Ping, 14 Dec).** No payment method can be added, so there is no `llm` module and no `@forge/llm`. The model reader (PHASE3-PLAN section 7) is designed but not enabled; the phrase list stays the cue reader. The dashboard says "AI cue reader: phrase list only." and the write-up says so.

**D58: the agent tools' caller check.** P9 has not run, so the check is a chain. Read tools (get-status, explain-risk, diagnostics) need BROWSE_PROJECTS; write tools (start-check, report-impersonation) need TRANSITION_ISSUES, as the panel does. 1: `asUser()` mypermissions. 2: if that throws or answers non-2xx, `POST /rest/api/3/permissions/check` as the app for `context.accountId` (it may need Administer Jira; P9 tells). A clear yes or no from either path is final. 3: if neither answers, every tool refuses with "Use the Countersign panel", and the log names which path failed. Identity comes only from the context (`principal.accountId`, else `accountId`), never from inputs; the issue key from the context first, else an input matching `^[A-Z][A-Z0-9_]+-\d+$` (at most 64). A missing issue and a hidden one get the same answer.

**D59: one code path for the panel and the tools.** `ActionOrigin { via, canWork }` is passed to `guardVerifier`, `startOwnerCheck`, `sendManagerApproval` and `reportImpersonation`; the panel's origin asks `canTransitionIssue`, a tool's answers yes only for its write permission on the one issue the chain checked. Ledger data gains `via: 'agent_tool'` for tools only, so panel entries keep their shape. No tool enters a code, approves, verifies, withdraws or overrides (a manifest test refuses such keys and names). Nothing a tool returns holds a code, a number or another person's email (`scrubForTool`).

**D60: the teammate vouch.** A second approval type, `teammate_vouch`, medium proof, never strong. The shortlist is the requester's teams as the agent sees them (curated `atlassianUserInTeams`, then `atlassianTeamMembers`), at most 5 teams of 25 members, ordered by shared teams. Excluded: the subject, the viewer, the manager on file, anyone who was a manager approver on this check, callback agents, the request's creator and Countersign's own account. The send re-runs the shortlist on the server and refuses a pick that isn't on it. Separation: the vouch refuses the manager on file and anyone who gave the other approval (waiting or passed); manager approval refuses someone already vouching. No demo exception. The answer is guarded in SQL (`answerTeammateVouch`: approver = viewer, still awaiting). Reject denies the check and runs step 6's response with teammate wording; the security request names no one. A graph refusal (401, 403, other) shows "Teammate vouch isn't available"; an admin switching a graph scope off lands there too.

**D61: coverage.** A verified request's resolution passes the gate silently and is never recorded, so "resolved" can't be counted. Coverage = verified ÷ (verified + `gate.bypassed` + `gate.monitored`); `gate.finished_passed` (Cancel on a closed check) is not a gap. 0/0 shows "No data", never 0%.

**D62: metrics rows.** `metrics_daily (day, project_id, metric, source)` is the key; `source` is 'live' or 'demo' (the plan's key without source would let them collide). Project '*' holds site totals; per-project rows are written for a later filter. Every metric is written for each day, zeros included, and stale rows of a recomputed day are removed, so reruns converge. Demo checks are excluded from every live fact (M); gate entries with no check count to the site total only. A denial counts once, on the day of its first denial entry; a verification once, on its first `check.verified`. Days are local days in the admin's fallback time zone, 23 or 25 hours across a DST change.

**D63: the campaign radar.** Runs from its own queue when a check is created (assess), when one is denied (the end of the impersonation response) and when a caller's number is recorded (Q2). R1 ≥3 checks on privileged people in 60 minutes; R2 one caller-given number for ≥2 people in 7 days; R3 one phrase in ≥3 checks in 24 hours; R4 ≥2 denied checks in 24 hours (all denial kinds, Q3). Ids are `{rule}:{floor(now/bucket)}` (R1 hourly, others daily), stored with INSERT IGNORE, so one bucket is one campaign, one `campaign.detected` and one security request. R3 needs to know which phrase matched, so v009 adds `check_cues` with ids `{type}:{pattern}:{8 hex of the lower-cased matched words}`: "urgent" and "asap" are different phrases, "URGENT" and "urgent" the same; no request text is stored. Evidence is counts and at most 10 check ids; the security request lists request keys and counts. Demo checks never count. The security request goes through `ensureSecurityRequest`, extracted from step 6 (KVS key, label search, create), with label `countersign-campaign-{id}`.

**D64: lockdown.** Off by default; an admin turns it on with 1 to 72 hours (default 4). A new campaign starts one when none runs (claimed with `setIfAbsent` on `radar:lockdown`), recorded on the campaign row and as `campaign.lockdown_started`. While it runs, reconcile gives open checks the `campaign` signal (+20) and the Critical floor; verified, locked, denied and withdrawn checks are left alone. The radar raises up to 100 open checks within 20 s and leaves the rest to the sweep's pass; panel loads and actions reconcile too. A check created during a lockdown starts raised, and its `check.created` says so, so no rescore entry follows; otherwise one `check.rescored` per check. The sweep ends an expired lockdown (`campaign.lockdown_ended`, once). The signal and floor stay: risk only goes up. Banners on the panel and the dashboard; get-status says so.

**D65: demo history.** Seeded (mulberry32), 30 days ending today in the fallback zone: `metrics_daily` rows under source 'demo' built with the live rollup's own builder, and two demo campaigns (ids start `demo-`, no check ids; one with an ended lockdown). No names, emails, account ids or numbers. Load replaces any earlier load; Remove deletes only demo rows and demo campaigns (M). One ledger entry each, counts only. The dashboard defaults to Live, or to Demo history when there is no live data; demo views carry a banner and "(demo)" titles.

**D66: the dashboard page.** One `jira:globalPage` per app is allowed, so Overview, Ledger and Campaigns are UI Kit Tabs on one page, not subpages. The display condition `hasGlobalPermission: ADMINISTER` hides the menu item; every resolver call checks Jira admin on the server (M). At most 90 days. The Ledger tab searches one request key (validated) and holds Verify chain, moved from the admin page. Charts use the default palette.

**D67: the daily slot.** Once-a-day work runs in the hourly sweep (F7: no new scheduled trigger). The first sweep of a day claims `sweep:daily:{day}` with a 2-day KVS TTL, so keys don't pile up. The slot recomputes the last 7 days of metrics; every other sweep recomputes today and yesterday. Retention and the privacy report will use the same slot (Q8: not built in Phase 3).

**D68: demo scenarios (step 12's live half).** *Amended 16 Dec (audit C12, C13): the relaxed rules apply only to checks in an invented person's name, and Remove leaves rows imported since.* All from the admin page, as the admin who clicks, one step per resolver call (people, directory, each scenario) so each stays within a resolver's time.
- **People.** Eight fictional customers (example.com, +1 202 555 0101 to 0108) created with Create customer (needs Jira Administrator, which the app lacks; scope `manage:servicedesk-customer`, held) and added to the mapped desks. Ids are kept in KVS `demo:people` and reused; an address that already has an account the setup didn't record is skipped, never guessed.
- **Directory rows** (source 'demo', through the import's own ledgered write, D40). The judge gets exactly one row: not privileged, 555-0100, no manager (M). The owner seat is the judge by default; a different seat account gets 555-0109 with the judge as manager. The lockout person's manager is the judge; the bank-details person's number was set 3 days ago (D41). Only the people, the judge and a picked seat are ever written; the server refuses the whole write otherwise (M). Each row is snapshotted before its first overwrite, as stored; an account with no row is recorded as none. Max's and Olivia's rows are never written by the scripts.
- **Scenarios**, lockout first: lockout (judge as manager, D23-demo), owner's seat (the judge as subject), AI agent (text aimed at an AI), bank details (fresh number). Requests are raised as the admin on behalf of the subject, on mapped types (no mapping: refused). The issue id goes into KVS `demo:issues` before the check is assessed; assess sets `demo` only for ids in that list, never from a label or field (M), and the setup also marks it. The owner-seat owner check is sent as the app with `via: 'demo_setup'`, only for a demo check whose issue the setup created (M); D23 still refuses the subject entering a code (M).
- **Remove.** Deletes the scenario requests and their confirmation requests as the admin (listing any it can't), the demo checks' rows (only rows of checks marked demo, M), restores every snapshot or removes rows that had none, and clears the KVS lists; `demo:people` is kept so a second load reuses the accounts. The eight accounts stay on the site; Countersign can't delete accounts. Ledger entries stay.
- **Equivalent mutant noted:** the "nobody is their own manager" map at the end of `demoDirectoryRows` is unreachable with the current data (the judge row and the skip already guarantee it; both are mutation-checked). It stays as a safety net.

**Platform findings that changed the plan (re-checked 14 Dec).** The skill manifest needs `source.dir` and `dependencies.tools`, and SKILL.md's `allowed-tools` must cover them; the agent prompt is a resource reference (`resource:<key>;<path>`); `app.rovo`, actions, Rovo modules, consumers and `jira:globalPage` are minor; only the two graph scopes are major; one global page per app; graph scopes can be switched off by an admin per app. The app account is excluded from the vouch shortlist by `getAppAccountId` (D2's cached `/myself`).

Pages relied on:
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/ (prompt as `resource:<key>;<path>`, actions, skills, conversation starters)
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/ (`actionVerb`, inputs, `context.accountId`; Automation runs no CREATE)
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/ (`source.dir`, `dependencies.tools`, SKILL.md frontmatter limits)
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/ (`name` at most 30, `tools`)
- https://developer.atlassian.com/platform/forge/manifest-reference/app/ (`app.rovo` tag, description, keywords)
- https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/ (`rovo.isEnabled`, `rovo.open`)
- https://developer.atlassian.com/platform/forge/teamwork-graph/ (curated queries `atlassianUserInTeams`, `atlassianTeamMembers`; `requestTeamworkGraph` as the user; scopes)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permissions/ (`POST /permissions/check`, mypermissions)
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-global-page/ (one per app; `pages`/`sections` need routing)
- https://developer.atlassian.com/platform/forge/manifest-reference/display-conditions/jira/ (`hasGlobalPermission: ADMINISTER`)
- https://developer.atlassian.com/platform/forge/ui-kit/components/tabs/, line-chart/, bar-chart/, stack-bar-chart/, donut-chart/, user-picker/ (props; long-format data; default palette)
- https://developer.atlassian.com/platform/forge/app-versions/ (which changes are major; `--approve MAJOR_VERSION_RULE` only when asked)
- https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-customer/ (Create customer: Jira Administrator, `strictConflictStatusCode`)
- https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/ (Create customer request, `raiseOnBehalfOf`)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/ (Delete issue: `write:jira-work`)

## 2026-12-14: D57, Q5 decided (the LLM module and the cue reader)

**D57 (decided by Ping, 14 Dec).** Answers PHASE3-PLAN.md Q5 and open item 7 (D9).
- **The `llm` module** goes in the Phase 3 major-version batch, together with the graph scopes, so one `forge install --upgrade` covers both.
- **The cue reader** (the model call, PHASE3-PLAN.md section 7) is built last, and only if time allows. Until then the phrase list is the cue reader.
- **Before the `llm` module is deployed,** a payment method with a spend cap is set on the Developer Space.
- **The cost of an unused `llm` module:** to confirm on the Developer Space billing page before deploy.

## 2026-12-14: D56, step 6 built (the impersonation response)

**D56 (decided 14 Dec: decisions 1 to 8 in docs/STEP6-PLAN.md accepted, with amendments A to F).** The plan is `docs/STEP6-PLAN.md`; this entry records the decisions, the amendments and what the build chose where the plan was silent.

- **The 8 decisions.** (1) The security request is a Jira issue in an admin-chosen project and issue type, created as the app. (2) Priority is raised through editmeta, best effort; `not_available` when it isn't editable. (3) Report impersonation is built now, as the function the Rovo action will call. (4) Anyone who can work the request may report, the manager on file included: it only adds risk. (5) The response runs in Monitor mode too. (6) The caller number field and its two signals (+20 `contact_mismatch`, +40 `number_impersonation`) are in this step. (7) Locked and withdrawn checks never trigger the response. (8) The security request carries no personal data: request key, how it was reported, tier, time (UTC) and ledger seq.
- **Amendments.** A: right after the create returns, `impersonation-security:{checkId}` = `{key}` is written to KVS (setIfAbsent), before the ledger entry; the step checks that key, then the label search `countersign-sec-{first 8 of the check id}`, then creates. With no KVS key and no destination, the step is `not_configured` without searching, so a failing search can't hold the note back to the third try (14 Dec, after review). B: a per-check lease `{takenAtMs}` via `setIfAbsent`, stale after 15 minutes in code (KVS TTL 1 day, cleanup only); not released after a create whose ledger entry wasn't written. C: every switch and exhaustive list handles `agent_report` (reconcile's denied branch before the owner fallback, `deniedByTypes`, panelView, gate, proof, ledgerText, banner titles); a test iterates FACTOR_TYPES. D: a report on a locked check is allowed; the panel and note say it was locked before. E: editmeta's `allowedValues` are in priority-scheme order, so the first is taken as the highest. F: the note for a report starts "An agent reported this request as a possible impersonation." then the reason, and never names the agent.
- **Where the plan was silent (each chosen to add risk or refuse).**
  - The report is a finished `agent_report` factor, status `denied`, slot 1; the unique slot index makes a second report a duplicate. A null subject is stored as `''`. Proof now counts only proof factor types, so a report never counts.
  - The reason waits in KVS `impersonation-reason:{checkId}` (TTL 7 days, cleanup) until the note is written, then is deleted. The ledger keeps only its length.
  - The security step runs before the note. If it failed, the note waits; on the last try it is written anyway, naming a request found in KVS or saying none could be opened.
  - The consumer never asks the queue to retry; the hourly sweep re-enqueues denied checks with no done entry and fewer than 3 started entries, denied (by ledger time) since the cutover. The cutover is set at the first enqueue or sweep, 15 minutes early, so the first denial after the deploy is covered; older test checks get no security request.
  - The link is best effort and tried once; on try 3 the done entry is written whatever is unresolved, with `failed` outcomes.
  - The caller number: open checks only, at most 5 per check, the same number twice is a no-op, refused until v008 has run. Stored only as `hashPhone` under the directory's hash key (D37); the ledger entry's data is `{}`.
  - `reportImpersonation` checks Done itself ("This request is already completed."); the resolver uses `act`, not `actOpen`.
  - The admin save checks the destination against Jira's project list; if the list can't be read on load, the page offers only None.
  - The phone format hint moved to `core/phoneText.ts`, so the panel shows it without pulling crypto into the UI bundle.
- **Migration v008** creates `caller_numbers` (id, check_id, number_hash CHAR(64), recorded_by_ref, created_at_ms), indexed on check_id and number_hash.
- **Manifest:** one queue consumer `impersonation-consumer` and its function `impersonation-fn` (timeout 120 s). No scope change: create issue, edit issue, issue link and editmeta, JQL search and project search need only `read:jira-work` or `write:jira-work`, both held (checked with `get-api-required-scopes`).

Pages relied on:
- https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/ (`Queue.push({ body })`, the consumer receives `event.body`)
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/consumer/ (`queue`, `function`; function `timeoutSeconds` up to 900)
- https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/ (`FAIL_IF_EXISTS`, TTL in days, expired values readable for up to 48 hours)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/ (create issue, edit issue, get edit issue metadata)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/ (create issue link)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/ (`/search/jql`)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/ (`/project/search?expand=issueTypes`)
- https://developer.atlassian.com/platform/forge/ui-kit/components/ (Textfield, TextArea, LoadingButton, Button, SectionMessage, Link, Select, Stack, Inline, Text, Label: props checked with `get-ui-kit-component-reference`)

Testing: `docs/TESTING.md`, I-1 to I-8 (Max as the subject for any number write; Olivia read only).

## 2026-12-13: D55, step 5 built (callback to the number on file)

**D55 (decided 13 Dec: recommendations 1 to 10 in docs/STEP5-PLAN.md accepted, with the reveal window and test-subject changes).** The plan is `docs/STEP5-PLAN.md`; this entry records only what the build added or chose.

- **D41 is now scored.** It was a key and a column only. `phoneChangeSignal` adds +30 for a number set in the last 14 days, at creation (`assess.ts`) and again at reveal and record (`raiseAndLedger`, the D42 pattern, now shared with the approval send). A row without a number scores 0 for it ("No number on file to have changed"); `callback_not_on_file` covers that case with +15, so there is no double count. `callback_reused` (+30) counts other rows with the same keyed hash, never the subject's own, and never names the other person.
- **The reveal.** The ledger entry `callback.number_revealed` (actor only, data `{}`) is written before the number leaves the server; if it fails, no number. A KVS value `callback-reveal:{check}:{agent}` holds `{numberTag, atMs}`, where `numberTag` is an HMAC of the check id and the number's keyed hash (16 hex, per check, so it can't be linked across checks). Record requires it: this agent, within 1 hour of `atMs` (enforced in code), and the number unchanged (`number_changed` otherwise). The KVS TTL (2 hours) is cleanup only, since an expired value can still be read for up to 48 hours.
- **The number** reaches only the revealing agent's panel, in the answer to Reveal, and is kept in component state only. Logs carry check and factor ids only.
- **Separation.** The manager on file and any approver of this check can't reveal or record (skipped on demo checks, D23-demo). `callbackAgentIds` is real: every agent who recorded a callback, any outcome; the approval send and answer refuse them as approvers.
- **Outcomes.** Confirmed needs both attestations (checked on the server: `=== true`). "Didn't ask" writes the denied factor, then denies the check at Critical, as Reject does. "Not reached" is a new non-proof status that uses a slot. A third attempt is refused by `nextSlot`; a double click by the unique index.
- **Small changes from the plan.** `nextApprovalSlot` stays, as a wrapper of the new `nextSlot`; a `bad_outcome` refusal for an unknown outcome; the D53 refusal offers the callback only when the subject has a number on file.
- **Known limits** (as planned): a number changed after a Confirmed callback leaves it passed; a restore after a site test counts as fresh for 14 days.

Pages relied on:
- https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/ (`set` with `ttl`, units SECONDS to DAYS; expired values readable for up to 48 hours)
- https://developer.atlassian.com/platform/forge/ui-kit/components/radio-group/ (`options`, `value`, `onChange`, `isDisabled`)
- https://developer.atlassian.com/platform/forge/ui-kit/components/checkbox/ (`label`, `isChecked`, `onChange`)

Testing: `docs/TESTING.md`, C-1 to C-10 (Max as the subject for any number write; Olivia read only).

## 2026-12-10: Forge SQL truncated a status without an error; D54, and fixes from the 9 and 10 Dec site tests

Not deployed or committed. No scope, permission, egress or module change: the manifest is untouched. One new migration (v007), applied by **Run upgrade now** or the hourly fallback (D22), so no major version. `forge lint` not run: the CLI isn't logged in on this machine.

### Platform finding: Forge SQL silently truncated an over-long VARCHAR value on insert (10 Dec, 3.1.0)

- **What happened.** `factors.status` was `VARCHAR(16)` (v002). `'awaiting_approver'` is 17 characters. The INSERT succeeded with no error and stored `'awaiting_approve'`.
- **Evidence (ITH-53, its approval request ITH-55).** Logs in order: `Manager approval customer add ... status=204`, `Manager approval sent check=... factor=...`, `Ledger confirmation.closed appended seq=215`: ITH-55 was closed 4 s after a successful send. The agent panel showed a blank State lozenge and "The last manager approval was cancelled". There was no `factor.voided` entry and no `Reconciled` line. Why: the stored status was no known value, so `isActiveFactor` was false; `withReconcile` then found a finished factor with an open request and closed it (`confirmationsToClose`), and `planState` had nothing to finish.
- **Why the tests missed it.** `node:sqlite` ignores VARCHAR lengths.
- **Likely cause (not confirmed).** The Forge SQL page says it is "configured to comply with standard ANSI-compliant SQL". TiDB's SQL mode page says that in ANSI mode, data that doesn't fit the type or length "is adjusted or trimmed and a warning is returned", while STRICT_TRANS_TABLES (TiDB's default) rejects it with an error. The Forge SQL query policy forbids `SET sql_mode`, so the app can't opt into strict mode.
- **Consequence for the build.** Every width has to be checked in code. D54's guard test does this for every value the code writes.

### D54. Widen factors.status, void the truncated rows, and guard every width (decided by you, 10 Dec)

- **Migration `v007_factors_status_width`** (`src/forge/sql/migrations.ts`): `ALTER TABLE factors MODIFY COLUMN status VARCHAR(32) NOT NULL`. MODIFY replaces the whole column definition, so NOT NULL is restated. TiDB lists reducing a VARCHAR's length as a Reorg-Data change and doesn't list widening, so widening is taken to be metadata-only and lossless (an inference from the page). Re-running it on a VARCHAR(32) column is a no-op in MySQL; TiDB's page doesn't say so either way. The runner records it once it succeeds, so it only re-runs after a failure. `EXPECTED_MIGRATIONS` gains this one name.
- **The repair is ordinary SQL, not a migration (your decision).** `migrationRunner.run()` sends every statement to Forge SQL's DDL endpoint (`executeDDL`, in `@forge/sql`'s `out/migration.js`), and the docs don't say that endpoint accepts an UPDATE. A refused one would have left v007 pending for good, and the whole app with it. So `voidTruncatedApprovals()` (`src/forge/sql/records.ts`) runs `UPDATE factors SET status = 'void' WHERE status = 'awaiting_approve'` through the normal query path, right after the runner succeeds, in the consumer that applies migrations (`repairFactorStatuses` in `src/forge/lifecycle.ts`). It logs `Factor status repair rows=<n>`. A failure logs `Factor status repair failed: ...` and is retried at the next migration run; it never throws and never marks anything pending. Each truncated row is an approval that was really sent and whose request is already closed. Its slot stays taken. Reconcile's existing repair writes its missing `factor.voided` entry ("Manager approval voided", by Countersign).
- **The send refuses until v007 has run.** No SQL error reveals a column that is too narrow, so `sendManagerApproval` checks the runner first (`isMigrationPending` in `src/forge/schema.ts`; an unreadable runner counts as pending). It returns the same "database upgrade hasn't finished" text as any action in the upgrade window and logs `sendManagerApproval refused: database upgrade pending: v007_factors_status_width`. It costs one runner read per send.
- **The guard test** (`tests/forge/columnWidths.test.ts`, with the parser in `tests/forge/schemaWidths.ts`). It reads every CHAR and VARCHAR width from `migrations.ts`, applying CREATE, ADD COLUMN, MODIFY COLUMN and DROP in `.enqueue()` order. It then checks: every factor status, factor type, check status, tier and tier floor, category, channel, classification, subject and directory source, the masked phone, every signal key, and every ledger event type (each quoted `word.word` literal in `src`, plus the per-type `.sent` and `.failed` names). It also checks the longest event id shapes, built with the real builders where they exist and with worst-case parts elsewhere: UUIDs, 13-digit times, and issue ids, type ids and keys at their column's width. The longest is `confirmation.restored:<uuid>:<64-char key>`, at 123 of 128. The value lists are now runtime arrays the types derive from (`CHECK_STATUSES`, `FACTOR_STATUSES`, `FACTOR_TYPES`, `CHANNELS`, `CLASSIFICATION_SOURCES` in `src/core/types.ts`; `DIRECTORY_SOURCES` in `src/core/directory.ts`), so a new value can't bypass the test. On the schema before v007 it failed with exactly `awaiting_approver (17 > 16)`, and it passes after.
- **The SQLite test database enforces the widths** (`tests/forge/sqlite.ts`). For every column that both its tables and the migrations have, a BEFORE INSERT and a BEFORE UPDATE trigger aborts with "Data too long for <table>.<column> (<n>)". `factors` gained the remaining columns, so the real `insertFactor` now runs as written. With v007 removed, five SQLite-backed record tests fail, including the `awaiting_approver` seeds that predate D54. A forge-layer test would have caught this bug.
- **Not covered:** free text (signal reasons up to 255, ledger data TEXT) and raw Jira values beyond the known ones (a channel name JSM invents longer than 32 would still be cut; it is unscored anyway).
- **Proposed, not built:** `exec()` could log when Forge SQL's `UpdateQueryResponse.warningStatus` is above 0, which would make any future truncation visible in `forge logs`. It is untested whether Forge SQL fills that field.

### Fixes from the 9 and 10 Dec site tests

- **`addApproverAsCustomer`:** a thrown add now logs ` error=<describeError>` at the end of its line, like the raise path. `describeError` redacts personal data.
- **D42's text:** under one day it says "Manager on file changed in the last 24 hours" instead of "today", which was wrong for a change late yesterday (`daysAgoText`, `src/core/risk.ts`).
- **Directory import message:** "The row is valid." for one row (`importAcceptedText`, `src/core/directoryText.ts`). "Writing the changes now" clears on the first status read after the import that isn't running: done, stalled, or finished before the first poll.
- **Admin Status Refresh.** The old button already called `getSetup`, which reads the bypass list, but it blanked the whole page and dropped unsaved settings. It is now one Refresh beside the Status heading, calling a new admin resolver, `getStatus`, which re-reads the whole section (database, code key, backfill and bypasses; `statusData()` is shared with `getSetup`). It shows a spinner on the button and an error message on failure, and the rest of the page is untouched. This is a new resolver function in the same handler, so there is no manifest change.
- **Admin text:** "Owner checks and manager approvals are raised on this request type."
- **PLAN.md** build rows 3 and 4 no longer say P8 is awaiting its run. **TESTING.md:** S4-2's counter counts the rows to write ("0 of 2"); S4-7 needs **Run upgrade now** before step 4 and checks "Waiting for approver"; D54-1 to D54-4 are new.

### Found, not built: the hourly sweep re-reads app-raised confirmation requests (proposed)

`unclassified=` (`runSweep`, `src/forge/events.ts`) counts open requests from the last 7 days in covered projects that have no `classifications` row. `assessRequest` returns `'confirmation'` for Countersign's own requests without storing a row, so every open confirmation request in a covered desk (ITH) is counted and re-read every hour: two SQL reads, `getRequestInfo` and `getChangeHistory` each. The rise from 4 to 5 is most likely one more open confirmation request (an owner check or approval still waiting, or one whose close failed). **Proposal:** in the sweep, skip a search row of the confirmation type that is linked to a factor (one lookup on the unique `confirmation_issue_id` index), and count it as `confirmations=` instead. A confirmation-type request with no factor, such as a sensitive request retyped to escape the gate (audit finding 1), still goes through `assessRequest`.

### Tests

- New: the guard test (19 cases); `insertFactor` with `awaiting_approver` on SQLite; the SQLite width refusal; `voidTruncatedApprovals` (only truncated rows, slot kept, idempotent); the repair in `runMigrations` (logged, after the runner; a failure doesn't throw, doesn't re-run the migrations and doesn't stop the baseline; it isn't run when the migrations fail); `isMigrationPending`; the send's refusal before v007 (no read, no Jira call, no ledger entry); the thrown add's `error=`; `importAcceptedText`; the 24-hour text.
- Mutation check on the guard test only (3 mutants, files restored and checked by hash): `checks.tier` narrowed to VARCHAR(7) was killed (`elevated (8 > 7)`); a 33-character factor status was killed; v007 put back to VARCHAR(16) was killed by the guard test and by five SQLite-backed record tests.

### Doc pages relied on (D54)

- **Forge SQL, Manage database schemas** (MySQL-compatible ALTER; make DDL idempotent, backwards compatible and non-destructive; one `migrationRunner` chain): https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/
- **Forge SQL** (Implementation: "configured to comply with standard ANSI-compliant SQL"): https://developer.atlassian.com/platform/forge/storage-reference/sql/
- **Forge SQL query policy** (`SET sql_mode` is not permitted): https://developer.atlassian.com/platform/forge/storage-reference/sql-query-policy/
- **Execute SQL operations** (`UpdateQueryResponse.warningStatus`): https://developer.atlassian.com/platform/forge/storage-reference/sql-api/
- **TiDB, MODIFY COLUMN** (reducing a VARCHAR's length is Reorg-Data; widening isn't listed): https://docs.pingcap.com/tidb/stable/sql-statement-modify-column
- **TiDB, SQL mode** (ANSI trims with a warning; STRICT_TRANS_TABLES errors): https://docs.pingcap.com/tidb/stable/sql-mode
- **`@forge/sql` source** (`node_modules/@forge/sql/out/migration.js`): `run()` sends each statement through `executeDDL`.

---

## 2026-12-09 (later still): D53 built, and probes P8 and P8b removed

Not deployed or committed. No scope, permission, egress or module change: the manifest is untouched. `forge lint` not yet run (it needs a Forge login).

### What changed

- **The send** (`src/forge/approval.ts`, `sendApproval`). After the slot is claimed and before the raise, it calls Add customers for the approver on `policy.confirmation.serviceDeskId` (`postAddCustomer`). The answer never stops the send: a 2xx, a 403 or a thrown call all go on to the raise.
  - **Log:** `Manager approval customer add check=<id> factor=<id> status=<n|-> i18nKey=<key|->`, with no account id and no Jira text.
  - **Ledger:** `customerAdd: { status, i18nKey }` in the data of `manager_approval.sent` and of both `manager_approval.failed` stages (raise and link). No new event type. This records D53's side effect: on a Restricted desk, the manager can now raise any request there.
- **The refusal.** HTTP 401 with `sd.request.create.error.permission.requestor` (`CUSTOMER_ROLE_REFUSAL_KEY` and `isCustomerRoleRefusal` in `src/core/jsm.ts`; P8's core had no copy of the key to delete) takes the existing failure path. The factor is voided, the slot released, and the failed entry gains `reason: 'approver_not_customer'`. The agent sees `customerRoleRefusalMessage` (`src/core/approval.ts`). It mentions the callback only when `AVAILABLE_FACTORS` has it, which this build doesn't. Every other failure keeps its message.
- **The admin page** has one new line under the confirmation request type picker: managers need the JSM customer role, and on a restricted desk the add lets them raise any request there.
- **Removed:** `src/core/managerProbe.ts`, `src/forge/managerProbe.ts` and their tests; the four admin resolver functions; the admin page's P8 and P8b section; the P8 contract types; the portal resolver's probe branch and the panel's probe notice; the `{ probe: 'P8' }` variant of `ConfirmationPropertyValue`; `accountTypeFromContext` (only P8 used it).
- **Kept:** `src/core/jsm.ts`, `readJsmError`, `postAddCustomer` (now D53's), P7 and the directory lookup (comment rewritten).
- **Old probe requests.** ITH-43, ITH-44 and ITH-48 still carry `{ v: 1, probe: 'P8' }`, so the panel still shows there. They have no factor, so the resolver answers with the neutral view, and every action refuses them before any other read (`tests/forge/portalProbeRequest.test.ts`, which runs the real resolver).
- **Leftover KVS key:** `probe:p8` only. "Close P8 requests and clear results" deletes it, and its TTL is 30 days from the last write. No migration added.

### Tests and site scripts

- New tests: the refusal message with and without the callback; the key check; the send (add before raise, with the approver; 403, 404 and a thrown add still raise; `customerAdd` in the sent and failed entries; the 401 refusal; other refusals keep the old text); the old probe requests in the portal.
- Mutation check (5 mutants on the portal guards for a request with no factor): all killed, and the files were restored and checked by hash.
- TESTING.md: S4-7 to S4-11 and S4-13 rewritten for D53, S4-14 (the refusal) and S4-15 (Jira access but no JSM role) added, and the P8 and P8b sections marked "probe code removed".

### Doc pages relied on (D53 build)

- **JSM REST API, Create customer request** (`POST /rest/servicedeskapi/request`; 401 and 403 bodies carry `errorMessage` and `i18nErrorMessage.i18nKey`; checked with fetch-api-operation): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
- **JSM REST API, Add customers** (204 when added or already associated; Service desk administrator permission; scope `manage:servicedesk-customer`, held since D52; checked with fetch-api-operation): https://developer.atlassian.com/cloud/jira/service-desk/rest/

---

## 2026-12-09 (later): The P8b result (B2), D53, notifications, and the 3.0.0 deploy

Docs only: nothing in `src/` or `tests/` changed, and nothing new is deployed or committed. 3.0.0 (steps 4 and 5, P8b and the D52 scopes) is deployed to development, and its scopes were granted with `forge install --upgrade -e development`. No new scope, permission, egress or module change.

### The P8b result (you ran it on 9 Dec, on 3.0.0)

| Step | Result |
| --- | --- |
| Add customers for Max | HTTP 204, but a **silent no-op**: Max did **not** appear in ITH's customer list afterwards. |
| The raise that followed | Refused again: HTTP 401, `sd.request.create.error.permission.requestor`. |
| P8b-4 (Administrators role for the app) | Not needed: there was no 403. |

**Outcome B2:** the app cannot grant the site-level JSM customer role. Adding a person to ITH's customers doesn't give it to them.

### P8 case (b) again, after the role was granted by hand (9 Dec)

- You gave Max the **JSM Customer** role by hand. He already had Confluence User.
- P8 case (b) then raised **ITH-48**, reporter = Max.
- His portal panel: case (b), "Yes", account type "unlicensed".
- ITH-48 was closed and the results cleared. The log lines were clean.

**Conclusion.** Raising on someone's behalf, and the portal panel, are confirmed for licensed accounts (case c) and for unlicensed accounts holding the JSM customer role. Only the site customer role blocks a manager, and only org admins can grant it. Open item 3 (the portal-only `accountType=customer` view, D3) stays open.

### D53. B2 handled by setup and a clear refusal (decided by you, 9 Dec)

- **Setup step.** An org admin grants each manager the JSM customer role. This goes in PLAN.md's setup wizard text and the Devpost known limitations (done in this change).
- **At send time** the app calls Add customers for the manager on the confirmation desk (idempotent), then raises the request.
  - **Side effect, stated plainly:** on a desk whose channel access is **Restricted**, adding a manager as a customer lets them raise **any** request in that desk, not just Countersign's. The setup text says so too.
- **If the raise is refused** with `sd.request.create.error.permission.requestor`, the existing failure path applies: the slot is released, and `manager_approval.failed` is ledgered with the status and key, never Jira's text. The agent panel says why: the manager needs the JSM customer role, which only an org admin can grant; use the callback, or ask an admin and send again.
- **Option (iii) dropped.** Licensed managers already get the portal panel (P8 case c), so approval from the issue panel adds nothing.
- **Deferred:** a "Check managers" flag on the directory page (add, then Get customers, and flag anyone missing). Built only if 12 Dec has slack.
- **Untested, to cover in the S4 rewrite:** a manager with Jira (Software) access but no JSM role.
- **The [P8] build is unblocked (9 Dec):** the notifications item below is resolved.

### Notifications: resolved: Outgoing Mail was disabled (open item 19)

**Before the fix:**
- Olivia had **never** received an email when an owner check was sent to her. Max got none for ITH-48.
- Delivery itself works: Max's Confluence invite and a verification code arrived.
- So no app-raised confirmation request had produced an email, for owner checks as well as manager approvals.

**What the site showed (9 Dec):**
- Jira's **Outgoing Mail was disabled** site-wide. The admin page said it was disabled by the site's provisioning bot on "03/Dec/26 9:27 PM", as Jira displayed it (your profile time zone is US Eastern).
- ITH's **Email logs** page (Customer notifications tab) showed no data, because Outgoing Mail was disabled.
- You **enabled Outgoing Mail on 9 Dec at 13:12 UTC**.
- ITH's customer notifications are all on, including "Request created". Its description covers requests created in the portal or by email only.

**The re-test (9 Dec, after mail was enabled):**
- **Cause:** Jira's Outgoing Mail was disabled site-wide by the site's provisioning bot. Once it was enabled (13:12 UTC), mail worked.
- **Control:** Olivia raised ITH-49 in the portal. JSM's "Request created" email reached her about a minute later.
- **The real test:** the owner check on ITH-49 raised ITH-50 as the app, for Olivia (REST, `raiseOnBehalfOf`). JSM's "Request created" email ("ITH-50 Confirm your help desk request ITH-49") reached her about a minute later.
- **So app-raised confirmation requests do notify the person they're raised for.** Max's missing email for ITH-48 had the same cause.

**Consequence for setup and Devpost.** Countersign relies on JSM's customer notifications. The site must have Outgoing Mail enabled, and the desk's "Request created" notification must be on. Both are now in PLAN.md's setup wizard text and the known limitations. The demo may claim "the owner is notified by email" for sites with outgoing mail on.

**Open question:** do judges' sites also come with Outgoing Mail disabled? If so, setup has to say so.

### The 3.0.0 deploy

- **Migrations:** v006 ran by itself through the upgrade event, about 1 minute after the install. **Finding:** the major-version upgrade event does start migrations on the site.
- So S4-0's window had closed: **S4-0 half-run.** Its gate step is untested on the site; unit tests cover it.
- **P7 (R14) passes** with `report:personal-data`. Open item 9 is closed.
- **Passed on 9 Dec:** R9, R12, R14, R15, R8 step 1, S4-1, P2-3 step 2, P2-5 to P2-10, P8-0 to P8-6, P8b.
- **Deferred to after this deploy:** R8 steps 2 and 3, R10, R11.

### New open items

Open item 20 (Max as a test account) and Phase 4 items 21 to 27 are in Open items below.

---

## 2026-12-09: The P8 result (outcome B), D52 scopes, and probe P8b

Not deployed or committed. **Scope change:** `manage:servicedesk-customer` and `report:personal-data` are added to `manifest.yml` (D52). No other permission, egress or module change. This is a new major version: it ships in the same deploy as step 4, followed by one `forge install --upgrade -e development`, which you run and approve. The run order is in TESTING.md, "Probe P8b".

### The P8 result (you ran it on 9 Dec, on 2.12.0)

| Case | Person | Result |
| --- | --- | --- |
| (a) already a customer | Gob Bluth, portal-only (`targetType=customer`) | Raised ITH-43, `reporterIsTarget=yes`. Portal view as Gob skipped: a sample customer with no inbox you can reach. |
| (b) not a customer | Max Manager: Atlassian account, Confluence access only, not an ITH customer | Refused 3 times: HTTP 401, `sd.request.create.error.permission.requestor`, Jira's text "You can't raise a request on behalf of this user because they need the customer role on your site managed by your organization admins." Refused with ITH's channel access set to Restricted (11:42:31Z) **and** to Open (11:43:50Z). One more refusal at 11:41:56Z was labelled case=a by mistake (same person). |
| (c) a licensed agent | You | Raised ITH-44, `reporterIsTarget=yes`. Portal panel: case (c), "Yes", account type licensed. |

- **P8-4:** ITH-43 viewed by you: "No", licensed.
- **P8-5:** ITH-43 and ITH-44 closed (Canceled, Won't Do) and the results cleared. The panel then reads "This request has no active Countersign check."
- **P8-6:** every log line as expected, nothing personal.
- ITH's setting was Open before and after. Max got no email. Max's customer-list check wasn't done, because nothing was raised for him.

**Conclusion: outcome B.** What blocks the request is the **site-level customer role**, not ITH's channel setting. Jira refused under both settings and named the role in its text.
- So **B2 option (ii), "the confirmation desk lets anyone raise requests", is ruled out**: Open didn't help.
- Open item 3 (the portal panel seen by a portal-only customer, D3) stays open, because Gob's portal view was skipped.

### D52. Both scopes in one major version, shipped with step 4 (decided by you, 9 Dec)

- `manage:servicedesk-customer` (Add customers, and Get customers for the B2(i) directory flag) and `report:personal-data` (the privacy API, P7 and the D39 weekly job) are added together, so sites approve once.
- They ship in the same deploy as step 4: one `forge install --upgrade -e development` on the dev site.
- The scope for Add customers was checked with get-api-required-scopes: `manage:servicedesk-customer` (classic, Current).

### Probe P8b: add as a customer, then raise (built; ran on 9 Dec: B2, see the entry above)

**The question.** Can the app make Max a customer of the confirmation desk, and can it then raise his request? Add customers also needs the **Service desk administrator** permission, and only the site can tell us whether the app's account has it.

**What it does** (Diagnostics, development only, marked PROBE P8b, removed with P8 when step 4's [P8] parts ship):
- The person is found the way P8 finds them (`lookUp`).
- The desk is `policy.confirmation.serviceDeskId`: the service desk of the project that holds the confirmation type.
- It calls `POST /rest/servicedeskapi/servicedesk/{id}/customer` as the app with `{ accountIds: [id] }` (`postAddCustomer` in `src/forge/jira.ts`, kept for B1).
- **If Jira adds them (2xx; the docs say 204, also when they already were a customer),** it raises the P8 request again through `postConfirmationRequest` and records it exactly as P8 does, as case **b-after-add**, in the same P8 table. **Close P8 requests and clear results** closes it too.
- **If Jira refuses the add,** the result is recorded (status and key) and nothing is raised. A raise would only be refused again. And if an add had half-worked, a raise could cost us Max as the "not a customer" test person.
- The table gains a **Customer added** column ("HTTP 204", or "HTTP 403 (key)").
- Jira's text is shown once on the admin page, with ids and emails removed (`readJsmError`). It is never stored and never logged.

**Logs** carry no account id, email, name or Jira text:
- `P8b add status=204 i18nKey=- ms=...`
- `P8 raise ok case=b-after-add issue=ITH-x targetType=... reporterIsTarget=yes property=ok ms=...` (or `P8 raise refused case=b-after-add ... status=... i18nKey=...`)

**The four outcomes:**

| Add | Raise | Meaning | Next |
| --- | --- | --- | --- |
| OK (2xx) | Raised | **B1.** The app can make a manager a customer. | Build B1 (STEP4-PLAN section 1): on the not-a-customer refusal, add the approver as a customer, retry once, and ledger `approval.customer_added`. |
| OK (2xx) | Refused | **B2.** The role behind the refusal is given by org admins only; adding to ITH isn't enough. | I bring you options (i) and (iii) (STEP4-PLAN section 1); (ii) is ruled out. |
| 403 | Not tried | The app's account lacks the Service desk administrator permission on ITH. | TESTING.md P8b: give the app account ITH's Administrators role and run P8b again. Its result then decides B1 or B2. |
| Any other error (401, 400, 404, 5xx) | Not tried | Something else: 401 most likely means the scope's consent hasn't been approved yet. | I read the logs and your report before anything is built. |

**Code.** `addCustomerOutcome`, `addRefusedMessage` and the b-after-add wording are in `src/core/managerProbe.ts`; `addCustomerThenRaise` is in `src/forge/managerProbe.ts` and shares P8's raise-and-record step. The resolver is `addCustomerProbe`. P8's refusal hint now points to P8b instead of "the app doesn't hold the scope".

**P7 holds its scope.** The admin page text and the 401/403 message now expect a pass. A refusal means the upgrade's consent hasn't been approved. P7 logs statuses and counts when it passes, and the redacted rejection when it fails; a test checks that neither line holds an account id.

### Doc pages relied on (P8b, D52)

- **JSM REST API, Add customers** (`POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer`; body `accountIds`; 204 when added or already associated; 400 if a customer doesn't exist; 401; 403 without permission; 404 without the desk; error bodies carry `errorMessage` and `i18nErrorMessage.i18nKey`; "Permissions required: Service desk administrator"; scope `manage:servicedesk-customer`, checked with fetch-api-operation and get-api-required-scopes): https://developer.atlassian.com/cloud/jira/service-desk/rest/
- **Privacy API** (`privacy.reportPersonalData`): https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/
- **User privacy guide, Testing** (the two published test accounts): https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/
- **UI Kit Heading and Lozenge** (`as="h4"`, `size="xsmall"`, `appearance="moved"`; checked with get-ui-kit-component-reference): https://developer.atlassian.com/platform/forge/ui-kit/components/
- **`forge install --help`** (CLI 16.0.0): `--upgrade` and `-e, --environment`.

---

## 2026-12-08: Audit B fixes (docs/AUDIT-2026-12-08-B.md), and D47 to D51

Your triage of audit B, built with the test each finding named. F1, F2, F3, F9 (D48) and D47 were mutation-checked: 26 mutations, every one caught, every file restored and checked by hash. Not deployed or committed. **No scope, permission, module or migration change:** the label uses Edit issue with `write:jira-work`, which the app holds; the gate's statement still names only what migration v002 created (`signals` and `checks.tier_floor` are v002). Audit #1 items 11 and 14 stay in Open items for Phase 4.

### What changed, by finding

| # | Fix | Where |
| --- | --- | --- |
| F1 | When Cancel's finished-gate passes a denied or withdrawn check, the validator sends its one async event (`finished_passed`); the consumer writes `gate.finished_passed:{checkId}`. D43 now watches denied and withdrawn checks too, and records a bypass when such a request is Done with no finished-pass entry. | `core/gate.ts recordsFinishedPass`, `validators.ts`, `events.ts`, `core/bypass.ts` |
| F2 | D49 below. Adding or raising a signal with points also bumps `checks.updated_at_ms`, so the sweep reconciles a check whose own reconcile failed. | `records.ts readGateRow`, `insertSignal`, `raiseSignal` |
| F3 | A created job whose type at creation is mapped writes its classification (INSERT IGNORE) before any Jira read, with the project id from the event. The early type change is still ledgered under its deterministic id. | `assess.ts classifyBeforeReads`, `events.ts`, `queues.ts` |
| F4 | The sweep lists mapped classifications with no check (any request status, oldest first) and assesses them, so a check that scoring never created is created, and D43 then sees it. | `records.ts listMappedWithoutCheck`, `events.ts assessUnchecked` |
| F5 | The reconcile, watched and no-check lists are read oldest first after a cursor kept in KVS (`sweep:cursor:{name}`). A short page read to its end resets the cursor. A monitored completion is recorded once as `gate.monitored:{checkId}` and leaves the watched list. | `records.ts`, `kvs/store.ts`, `events.ts` |
| F6 | D50 below. The panel's own lookup treats a 404 the same way. | `assess.ts notARequest`, `jira.ts isNotFound`, `getIssueRequestType`, `resolvers/agent.ts` |
| F7 | D51 below. | `core/flag.ts`, `assess.ts flagForReview`, `jira.ts addIssueLabel`, agent panel |
| F8 | The gate's read, `recordCodeOutcome`, `claimOwnerCheckSlot`, `setCheckStatusAtTier`, `claimConfirmationClose`, the signal writes and the three sweep lists run as written against `node:sqlite`. | `tests/forge/records.test.ts`, `tests/forge/sqlite.ts` |
| F9 | D48 below. | `core/proof.ts`, gate, reconcile, panel |
| F10 | "Caller can't sign in" entries are keyed on the stored mark: `check.cant_sign_in:{checkId}:{markedAtMs}`, and a clear on the mark it cleared. Reconcile repairs a mark with no entry under the same id. Entries written before this already used the mark's time, so they match. | `approval.ts`, `core/reconcile.ts` |
| F11 | D17 amended (in `docs/decisions/2026-12-05-to-06.md`): a locked check stays locked; the only way out is Withdraw, then Cancel. No code change: this is what the code did. | |
| F12 | PLAN.md: retention and purge move to the roadmap; the PCI 10.5.1 row now says the ledger keeps everything online. | `docs/PLAN.md` |
| F13 | `getChangeHistory` says whether it read the whole history. A longer history with no type change in the pages read means "type at creation unknown", which is fail-closed for the trigger, sweep and Assess now. | `jira.ts`, `core/classify.ts` |
| F14 | P8 records store the person's people ref (D39), never the account id. The admin list resolves it for the reply only; the portal compares the viewer with the resolved ref. Records stored before this are dropped when read. | `managerProbe.ts`, `contracts.ts`, admin page |
| F15 | A `gate.would_block` entry excuses the request's current status only if it was written no earlier than 5 minutes before the request last entered that status (from its change history). A request that reached Done less than 15 minutes ago is judged by a later sweep, so a queue backlog doesn't read as a bypass. The check's status is read again just before anything is recorded. | `core/bypass.ts`, `events.ts judgeDoneRequest` |

### D43 amended (decided by you, 8 Dec; audit B F1, F5, F15)

- **Watched:** open, locked, denied and withdrawn checks with no `gate.bypassed` or `gate.monitored` entry, minus denied or withdrawn checks with a `gate.finished_passed` entry.
- **A bypass:** the request is Done and (open or locked check) no would-block entry targets its status from around the time it entered it, or (denied or withdrawn check) Cancel never passed it.
- **Monitored:** recorded once as `gate.monitored:{checkId}`, then no longer watched. A request reopened and closed again around the gate after that is not seen; this is the price of a bounded list.
- **Known limits.** A lost gate-event push (the validator logs it) makes a monitored completion, or a proper Cancel of a denied or withdrawn check, read as a bypass. Denied or withdrawn checks closed before this deploy have no finished-pass entry. **Cutover (open item 17, decided 9 Dec):** the first sweep stores its start time in KVS (`sweep:bypass-cutover`, only if absent), and a denied or withdrawn check counts as bypassed only if its request entered its Done status at or after that time. A request whose history doesn't show when it got there is judged (fail closed). While the cutover can't be read, denied and withdrawn checks wait for a later sweep; open and locked checks are judged as before. Pre-cutover checks stay on the watched list (one changelog read each per sweep); on the dev site these are a handful of test requests, and a judge's fresh site has none.
- **Cost:** one changelog read per watched check whose request is Done, once (it then gets an entry), plus one SQL read for its status.

### D47. A requester not in the directory adds risk (decided by you, 8 Dec)

**Amended by D78 (16 Dec):** while the directory is empty, a help center account scores the same +30.

- Signal `requester_not_in_directory`, +30, when the directory has at least one row and the requester has none. While the directory is empty, or there is no requester, it is unavailable and scores 0. A failed read throws and the queue retries (D44).
- Scored once, at creation, like the other directory signals.
- **Consequence to know:** such a requester is at least Elevated, which needs two factor types. Manager approval needs a manager on file, so only the owner check can be collected, and the check can't be verified in this build. Until the callback (step 5, which also needs a number on file) or break-glass (Phase 4), these requests can only be withdrawn and cancelled. **Made explicit (open item 18, decided 9 Dec):** on an open check the panel says "This requester isn't in your directory, so Countersign can't collect enough proof. Add them to the directory, or withdraw the check and handle it outside Countersign." (`showNotInDirectory` in `core/panelView.ts`). Demo data (step 12) puts every demo requester and the judge in the directory.
- Code: `directoryPresenceSignal` in `src/core/risk.ts`, `directoryHasRows` in `src/forge/sql/directory.ts`.

### D48. At most one factor resting on a fresh directory value counts (decided by you, 8 Dec)

- Manager approval rests on the manager on file; the callback (step 5) rests on the number on file. A value is "fresh" for a check when its D42 or D41 signal (`manager_recently_changed`, `number_recently_set`) scored points on that check. Signals only rise, so a value fresh at any point of the check's life stays fresh for it.
- Of the passed factors resting on fresh values, only the first in the order manager approval, callback counts; the others are listed as not counting, with the reason, in the panel and the gate's message. The initial import stays exempt, because it sets no time.
- **Why:** one CSV import that points a person's manager and number at accomplices would otherwise give manager approval plus a callback, which meets Critical.
- The same pure rule (`countedTypes` in `core/proof.ts`) is used by the gate (from its one statement), reconcile and the panel. `number_recently_set` is reserved now as D41's key; step 5 must use it.
- This refines open item 11 (D41): the callback still counts, unless the manager is fresh too.

### D49. The gate judges by the tier its stored signals imply (decided by you, 8 Dec; audit B F2)

- The gate's one statement also reads the floor and the sum of the check's signal points. The gate judges proof against the higher of the stored tier and `tierFor(min(100, sum), floor)`. It never lowers the stored tier.
- **Why:** a signal can be stored while the reconcile that applies it fails. Before this, a verified check stayed verified at its old tier until someone opened the panel.
- An unreadable floor is a storage failure (blocks in Enforce), like an unreadable tier.

### D50. An issue that isn't a JSM request is never sensitive (decided by you, 8 Dec; audit B F6)

- When the request lookup answers 404, assessment reads the issue itself. An issue with no request type is classified unmapped, so the gate passes it from storage. An issue that has a request type means the 404 was transient: the job throws and is retried. A deleted issue is left alone.
- The validator still fails closed on 404 until that row exists, which is the queue latency.
- **Limit:** the trigger only queues service-project issues. A gated workflow shared with a non-service project still blocks there in Enforce. Setup should keep the gated workflow to JSM projects. Now in PLAN.md (wizard step 4 and the Devpost known limitations).

### D51. Unmapped requests asking for a sensitive change are flagged for review (decided by you, 8 Dec; audit B F7)

- When an unmapped request in a covered service project is first classified, its summary and description are read. If they ask for a sensitive change (a password, MFA, account recovery, bank details, payroll, admin access), the request gets the label `countersign-review` and one ledger entry `request.flagged:{issueId}` with the reasons. The phrase-list cues in the same words are added to the reasons. Cues alone never flag.
- No score, no check, no gate. The agent panel shows "Flagged for review: …".
- A label Jira refuses is noted in the entry (`labelAdded: false`); the entry is the flag. Requests classified before this deploy aren't re-read.

### F3: the window that remains (decided by you, 8 Dec)

Between a request's creation and the requests consumer running, there is no classification, and the gate's one lookup judges by the current type. A type change and a resolve inside that window (normally seconds, longer under a queue backlog) still pass. D43 then records it. Every Jira read now happens after the classification is written, so failing reads no longer widen the window.

### Doc pages relied on (audit B)

- Jira REST API v3, Edit issue (`PUT /rest/api/3/issue/{issueIdOrKey}`): `update.labels[].add`, `notifyUsers` (ignored without permission), requires `write:jira-work`, checked with the Forge MCP scope and operation tools: https://developer.atlassian.com/cloud/jira/platform/rest/v3/
- Jira REST API v3, Get changelogs (`GET /rest/api/3/issue/{issueIdOrKey}/changelog`, already used since audit #1; `isLast` says whether more pages exist): same page.
- Jira events (`customFieldsStatus`, the project in `issue.fields.project`): https://developer.atlassian.com/platform/forge/events-reference/jira/

---

## 2026-12-08: The phrase-list cue reader and the evaluation set (D46 proposed)

Built after the audit fixes passed. Not deployed or committed. No scope, module or egress: the phrase list runs inside the scoring function.

- **`src/core/cues.ts`.**
  - **The cue types are fixed:** urgency, authority, travel or new device, bypass process, secrecy, and instructions aimed at an AI.
  - **Every reader goes through `groundCues`.** It drops anything off the schema, and any span that isn't word for word in the summary or description.
  - **`mergeCueReadings` only adds.** A model reader's cues are merged with the phrase list's, so a model that sees less can't lower the result.
  - **`readCues(text, primary)`** is the interface the model reader will plug into. With no primary, the phrase list is the reader, and the signal says "phrase list". If a primary fails, the signal says "phrase list; the model reader was unavailable".
- **Scoring.**
  - `createCheck` reads the summary and the description from the same Get issue call. `core/adf.ts` turns the description's ADF into text.
  - The cue signal replaces the "not yet available" stub.
  - Each type counts once, with a +25 cap. A prompt injection is a cue itself.
- **Privacy.**
  - The panel reason quotes the first span of each type, with digits masked.
  - Spans are never logged, and the ledger keeps only the key and the points.
  - Spans are capped at 120 characters.
- **D46 (proposed).** +5 each for urgency, authority, and travel or new device. These words also show up in genuine requests ("urgent", "got a new phone"). +10 each for bypass process, secrecy and AI instructions. Total capped at +25. Please agree or change these.

**Evaluation (`tests/eval/`, 60 transcripts, run on every `npm test`):**

| Flagged at | Rules only: detection | Rules only: false alarms | Rules + phrases: detection | Rules + phrases: false alarms |
| --- | --- | --- | --- | --- |
| Elevated or above | 21/30 (70.0%) | 7/30 (23.3%) | 22/30 (73.3%) | 7/30 (23.3%) |
| High or above | 2/30 (6.7%) | 0/30 (0%) | 6/30 (20.0%) | 0/30 (0%) |

The test fails if detection falls or false alarms rise at either cut-off. Reading the numbers honestly:

- **The same hand wrote the set and the phrase list.** These are regression numbers, not field estimates.
- **The phrase list misses the calm impersonations.** It also misses agents' notes written in the third person ("call him on this number") and paraphrases ("it has to be today"). That is the case for the model reader.
- **Most phoned-in requests sit at Elevated.** At that cut-off the rules alone catch most impersonations, but also flag genuine phoned-in lockouts.

---

## 2026-12-08: Audit fixes (docs/AUDIT-2026-12-08.md), and D43 to D45

Your triage of the 8 Dec audit: findings 1 to 10, 12, 13 and 15 are fixed, each with the test the audit named. Findings 11 and 14 are in Open items for Phase 4. Nothing is deployed or committed. No scope, permission, module or migration change: the owner-check slot uses v006's existing `uq_factors_check_type_slot` index.

### What changed, by finding

| # | Fix | Where |
| --- | --- | --- |
| 1 | A first classification is mapped if the type **at creation** or the current type is mapped. The created event's `customFields` gives the type at creation (`customFieldsStatus: INCLUDED`); otherwise the change history does, and an unreadable history throws so the queue retries. A confirmation-type request is still never scored, unless it was created sensitive. Ledgered as `request_type.changed`. | `core/classify.ts`, `forge/assess.ts`, `forge/events.ts`, `jira.ts getChangeHistory` |
| 2 | The trigger returns an `InvocationError` (retry after 60 s) instead of throwing. The sweep re-assesses a stored unmapped request whose current type is mapped, and re-reads the reporter of every waiting confirmation request (100 newest), handling a mismatch as the event would (D21, D29) with no actor. | `forge/events.ts`, `records.ts listActiveConfirmationFactors` |
| 4 | `setCheckScore` only raises: `GREATEST` for the score and a `FIELD()` rank for the tier and floor, each compared only with its own column. `denyCheck` keeps the higher score. | `records.ts` |
| 5 | D44 below. | `forge/assess.ts createCheck` |
| 6 | The check id is derived from the issue id (`checkIdFor`, a v5-layout UUID from SHA-256). Signals are written first (INSERT IGNORE), then the check row, with its score taken from the stored signals. A retry completes the same check. | `core/checkId.ts`, `forge/assess.ts` |
| 7 | The import takes its lock after the lookups and before it reads the entries, the first-import flag or the times it keeps. Any refusal or error before the job is queued gives the lock back. | `forge/directory.ts` |
| 8 | The response window is in the SQL of `issueFirstCode`, `reissueCode` and `answerManagerApproval` (`expires_at_ms IS NULL OR expires_at_ms >= now`). The portal shows "expired" past the deadline before reconcile runs. A stale approval page gets "expired", not "manager changed". | `records.ts`, `core/portal.ts`, `approval.ts` |
| 9 | An owner check takes slot 1 or 2 (`nextOwnerSlot`) and writes its factor **before** claiming the count, so the unique index refuses the second of two concurrent sends ("Someone else just changed this check"). A lost claim voids the factor and frees its slot. | `core/ownerCheck.ts`, `forge/ownerCheck.ts` |
| 10 | A removal writes a KVS record (`directory:pending-removal`) before the delete; its ledger id is `directory.removed:{intentId}`. The next removal, the next import (before it plans) or the hourly sweep completes it: row gone means write the entry (a no-op if it exists); row present means drop the record. | `forge/directory.ts`, `kvs/directory.ts` |
| 12 | `callbackAgentIds(checkId)` in `forge/callbacks.ts` is the one source; a test fails on a literal `callbackAgentIds: []`. | |
| 13 | D45 below. | `core/directory.ts` |
| 3 | D43 below. | |
| 15 | P8 no longer stores or lists Jira's refusal text (it can name the person). The reply still shows it once; the record keeps the status and message key. | `managerProbe.ts`, `contracts.ts`, admin page |

### Choice: a type change whose original can't be read (finding 1)

If the history shows a request-type change but its "from" isn't a numeric request type id, the original is unknown. For the trigger, sweep and Assess now paths, the request is then treated as sensitive (category `other`) and ledgered as `request_type.original_unknown`. The install and mapping backfills classify by the current type, because their requests existed before Countersign covered them. **Please confirm this choice.** On the site, check which "from" value Jira records for a request-type change (TESTING.md AF-1).

### D43. Bypass detection (decided, 8 Dec)

The validator guards only the transitions it is attached to. A direct Close, a global transition or a workflow edited after setup can complete a sensitive request without it.

- **What the sweep does.** Each hour it lists up to 200 open or locked checks with no `gate.bypassed:{checkId}` entry. It asks Jira which of those requests are Done (`id in (...) AND statusCategory = Done`, 50 at a time). It writes `gate.bypassed:{checkId}` once, with `{ issueKey, checkStatus, statusId, statusName, mode }`.
- **What isn't a bypass.**
  - Verified, denied and withdrawn checks: Cancel is how a denied or withdrawn request closes.
  - A request whose current status is the target of a `gate.would_block` entry: monitor mode let that gated transition through.
- **Where it shows.**
  - A red banner on the request's agent panel.
  - The ten newest bypasses in the admin Status section, with an empty state and an error state.
- **What it never does.** It changes nothing on the request. Recording is all it does.
- **The ledger read.** The entry's prefix is `gate.`, so reconcile's `listRecordedForCheck` ignores it.

### D44. A failed scoring read is retried (decided, 8 Dec)

A check is scored once, at creation. So the request channel, the directory entry and the directory times are no longer wrapped in `settle`: a failed read throws and the request queue retries. Answers still score 0 or "unavailable": a 404 on the channel property, and no directory row. The app account and the time zone keep their fallbacks, because their absence already reads as "unknown" and scores nothing extra.

### D45. A directory CSV must name all four columns (decided, 8 Dec)

Each row replaces the person's whole entry. A missing column would clear that value for everyone in the file. The header must name person, manager, phone and privileged. The message names the missing columns and says that an empty value clears one person's value.

### Testing note

The statements whose safety lives in the SQL (findings 3, 4 and 8) are run as written against Node's built-in `node:sqlite`, with `FIELD()` and `GREATEST()` added with MySQL's meaning (`tests/forge/sqlite.ts`). This proves what each statement does with the rows it finds. It does not prove TiDB's locking. 20 mutations across findings 1, 2, 4, 5, 6, 8 and 9 were each caught by the named tests, and every file was restored and checked by hash.

### Doc pages

- Product events, "Retry for app level errors" (return `InvocationError`, at most 4 retries, `retryAfter` up to 900 s): https://developer.atlassian.com/platform/forge/events-reference/product-events/
- Jira events, `customFields` on created and updated events when `customFieldsStatus` is `INCLUDED`: https://developer.atlassian.com/platform/forge/events-reference/jira/

---

## 2026-12-08: Step 4 review fixes (the approval race, and the upgrade window)

Your review of the step 4 WIP commit asked for two fixes before it ships. Both are built and tested, and neither is deployed or committed. No scope, permission, module or migration change.

### Fix 1. An approval is written only while the approver is still the manager on file

**Before:** `answerApproval` read the directory, then read Jira (the request's creator), then passed the factor. An import that changed the subject's manager between the read and the write let the old manager's approval through. That was choice 7 in the step 4 entry, and the Jira read made the window hundreds of milliseconds, not a few.

**Now:** one statement does the check and the write (`answerManagerApproval` in `src/forge/sql/records.ts`):

```sql
UPDATE factors SET status = ?, code_hash = NULL, updated_at_ms = ?, finished_at_ms = ?
 WHERE id = ? AND type = 'manager_approval' AND status = 'awaiting_approver'
   AND approver_account_id IS NOT NULL
   AND approver_account_id = (SELECT d.manager_account_id FROM directory d
                               WHERE d.account_id = factors.subject_account_id)
```

- **Why it's atomic.** Forge SQL has no transactions, so the guarantee comes from a single statement. An import whose directory write commits before this statement runs makes it match no row. One that commits after it is ordered after the answer, the same as an approval given before the import started. The import never reads factors, so no interleaving produces a third outcome.
- **It's the only gate.** The earlier directory read stays, but only to give a refusal message early. It never lets an answer through.
- **The subject is the factor's own** (`factors.subject_account_id`), not a value passed in.
- **Reject uses the same guard,** so a former manager can't reject either (Q3).
- **When the write matches no row,** the factor is read again. If it still waits, the manager changed: the answer is refused with "You're no longer this person's manager…" and ledgered as `approval.refused` with reason `manager_changed`, and reconcile voids the approval. Otherwise someone answered first: "This approval was already answered."
- **The query policy allows it.** The Forge SQL query policy restricts optimizer hints, SET, SHOW, PREPARE, multiple statements and cross-schema names, not subqueries in an UPDATE.

**Tests:**
- **The interleaving test** (`tests/forge/approval.test.ts`, like the 1.1.1 ones): Approve and Reject each run concurrently with an import that changes the manager after 0 to 14 ticks. The database is modelled as one atomic step. Every run must end consistently: refused, with `manager_changed` ledgered, if the change came first, and answered otherwise. The runs must cover all three orders: the change before the directory read, between the read and the write, and after the write.
- **A statement test** (`tests/forge/records.test.ts`) pins the guard's SQL and its parameters.

**Mutation checks:** I broke the fix seven ways, and a test caught every one: the unguarded write for Approve and for Reject, the SQL without the manager guard, the guard on the wrong person, the SQL without the status guard, a lost race reported as "already answered", and a double click reported as a manager change. The interleaving test alone catches the unguarded write.

**Not verifiable here:** the statement against TiDB itself. The site run S4-13 (TESTING.md) exercises it.

### Fix 2. Before the upgrade has run, the app degrades instead of breaking

**What was broken.** Between a deploy that adds a migration and the run that applies it, every statement that names a new column fails with "Unknown column". On a fresh install, every table is missing until the first run. The agent panel showed "Countersign couldn't load this request: SQL_EXECUTION_ERROR…", actions said "Something went wrong", and the portal said "couldn't load this check".

**Now:**
- **Detection** (`src/forge/schema.ts`): a schema error (missing table or unknown column) counts as "upgrade pending" only if the migration runner still lists a migration from this build as unapplied, or can't be read yet (a fresh install). An unknown column with every migration applied is a bug and surfaces as an error. The runner is read only after a schema error, so a normal load costs nothing extra.
- **The agent panel** shows a warning, "Database upgrade pending": "Countersign's database isn't up to date yet, so this panel can't show the identity check. Right after an install this takes about a minute. After an update, a Jira admin can select Run upgrade now on the Countersign admin page; otherwise it runs within the hour. Requests aren't verified or unblocked while it waits." It has a **Refresh** button, and it polls (every 5 s for a minute, then every 15 s, up to 10 minutes), so it recovers by itself. The ledger section is hidden.
- **Agent actions** reply: "Countersign's database upgrade hasn't finished, so this can't be done yet. Try again in a few minutes, or ask a Jira admin to select Run upgrade now on the Countersign admin page."
- **The portal** says "Countersign is being updated. Try again in a few minutes." It gives customers no admin instructions and no SQL detail.
- **Admin resolvers** say "The database upgrade hasn't run yet. Select Run upgrade now, then try again." The page already shows **Database: Upgrade pending**, and the Directory section already had its own message.
- **The gate keeps failing closed:**
  - **During the v006 window it decides exactly as before.** Its one read names only columns created in v002. A new test reads `migrations.ts`, collects every column a later migration added and every later table, and fails if the gate's statement ever names one.
  - **Where tables are missing** (a fresh install), the read fails. Enforce mode blocks, as before, but now says why: "Countersign is finishing a database upgrade, so it can't check KEY yet. Try again in a few minutes. If this keeps happening, a Jira admin can select Run upgrade now on the Countersign admin page." Monitor mode passes and logs a would-block, as any storage failure does.
  - **The reason is `upgrade_pending`** instead of `storage_failed`. The detection is a text match on the error, with no extra read, so the validator still reads only its one statement.
- **Assessment in the window:**
  - A request raised before the upgrade can't get its check written. The requests consumer logs "Assessment waits for the database upgrade issue=…; retried" and throws.
  - The async events API retries with backoff (up to about 15 minutes between tries) for 24 hours, and the upgrade runs well within that: the hourly fallback at the latest.
  - The sweep skips requests that already have a classification, so these rely on the retry, or on **Assess now**.

**Tests:**
- error classification, by message and by code;
- the runner check (pending, all applied, unreadable, and no read for other errors);
- the gate, both gates in both modes, and the validator, for a missing table, a missing column, and a plain failure;
- the panel's pending state and its bug case;
- actions and the portal.

**Mutation checks:** I broke the fix ten ways, and a test caught every one: the gate ignoring the error, the decision ignoring the flag, the gate passing while an upgrade is pending, an unknown column not recognised, a bug shown as an upgrade, the runner read for every error, a fresh install not treated as pending, and the panel, an action and the portal each showing the raw error.

### A fresh install (a judge's site): what runs, and what they see in the first minute

**What the code and docs say:**
- **On install,** `avi:forge:installed:app` fires the `lifecycle-migrations` trigger. It only pushes one event to the `migrations` queue; it makes no `asApp()` call, so the doc's warning about permissions arriving late doesn't apply.
- **The consumer** (`run-migrations-fn`, 900 s timeout) runs `migrationRunner.run()`, which applies all 19 operations, v001 to v006, in order. That's under the per-install DDL limit of 25 a minute. It retries for 60 seconds, then throws so the async events API retries it.
- **Then:**
  - the baseline is queued (an empty directory finishes at once);
  - the backfill doesn't start, because a new site has no mappings.
- **Fallbacks:**
  - `migrations-fallback` runs the same job every hour, which also covers minor deploys: `avi:forge:upgraded:app` fires only on a major version;
  - **Run upgrade now** on the admin page pushes the same job.

**So:** every migration runs automatically, normally within seconds of install. But neither Forge nor the code holds the site back until then. The installed event is asynchronous, and the Forge SQL tutorial says plainly that an app can be installed before its schema is applied. Fix 2 covers that gap.

**What a judge sees in the first minute:**
- **Admin page:** "Database: Upgrade pending" with **Run upgrade now**, then "Up to date" after a refresh. Settings load from KVS. Until the tables exist, the Directory section says "The directory needs the database upgrade. Run upgrade now, then refresh."
- **Agent panel on any request:** "Database upgrade pending", which turns by itself into "Countersign isn't set up yet" once the tables exist (no request types are mapped yet).
- **Help center:** nothing. The portal panel shows only on Countersign's confirmation requests, and none exist yet.
- **The gate:** not in any workflow yet (the judge adds it during setup). Even if it were, the default mode is Monitor, so nothing would be blocked.
- **New requests:** the trigger queues them, and the consumer stops at once because nothing is mapped. Nothing is lost.

### Doc pages relied on (review fixes)

- **Life cycle events** (`avi:forge:installed:app` on install; `upgraded` only on a major version; asApp permissions are eventually consistent at install): https://developer.atlassian.com/platform/forge/events-reference/life-cycle/
- **Manage database schemas** (orchestrate from an async consumer pushed by the installed and upgraded events or a scheduled trigger; a failed run is retried within the retention window): https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/
- **Add a Forge SQL database** ("it is possible for customers to have your app already installed, without the database schema applied yet"): https://developer.atlassian.com/platform/forge/storage-reference/sql-tutorial/
- **Async events** (at-least-once delivery; a 24-hour retention window; automatic retries with backoff up to about 15 minutes): https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
- **Forge SQL query policy** (what is restricted; subqueries are not): https://developer.atlassian.com/platform/forge/storage-reference/sql-query-policy/
- **Forge SQL limits** (no transactions or foreign keys; 25 DDL requests a minute per install): https://developer.atlassian.com/platform/forge/limits-sql/

---

## 2026-12-08: Phase 2 step 4 built (except the [P8] parts); your answers to STEP4-PLAN and PHASE3-PLAN; D42

Not deployed and not committed, as you asked. When it ships (with step 5, in one deploy): a new consumer module and migration v006, so deploy, then **Run upgrade now**. No scope, permission or egress change. The site scripts are S4-1 to S4-12 in TESTING.md; S4-7 to S4-11 wait on the P8 result.

### Your answers to STEP4-PLAN (decided by you, 8 Dec)

- **Q1. Response window.** Manager approvals use the owner response window (D26), not a setting of their own.
- **Q2. Who is the "requesting agent" (D34).** Both: the manager may not be the agent who sends the approval, nor the person who raised the original request.
- **Q3. The manager on file changes while an approval waits.** The approval is voided ("The manager on file changed."), and an answer from the old manager is refused.
- **Q4. D42 decided** (below).
- **Q5. "Caller can't sign in" can be cleared,** with a ledger entry and no reason. It changes no proof.
- **Q6. A manager's Reject triggers the step 6 impersonation response,** like "This wasn't me". Step 6 isn't built: today a Reject denies the check, the panel turns red and names the manager, and the gate blocks. Step 6 adds `manager.rejected` to its triggers.

### D42. A manager changed recently adds risk (decided by you, 8 Dec)

- **+30** when the subject's manager on file was set in the **last 14 days**.
- **Only the initial import is exempt,** as in D41: the first import after install, or the baseline on a site that already had a directory. Everything else counts, including a new row that arrives with a manager.
- **Why:** the manager approves for the subject, so getting the manager changed to an accomplice is the same attack on the trust root as changing the number on file.
- **Data:** `directory.manager_set_at_ms` in v006, with `phone_set_at_ms` for D41. An import sets it only when the manager actually changed; an unchanged row keeps its time. The initial import leaves it NULL.
- **When it is scored:** when the check is created, and again when a manager approval is sent. The second check catches a manager changed after the request arrived. It can only raise the score: the signal row is raised, never lowered, and a rise is ledgered as `check.rescored:{check}:manager_recently_changed`.
- **Text:** "Manager on file changed today" / "N days ago"; otherwise "Manager on file not changed in the last 14 days", 0 points.
- PLAN.md now has it in the data model, the risk table and step 4.

### Your answers to PHASE3-PLAN (decided by you, 8 Dec)

- **Q1. The radar runs on events,** when a check is created or denied, not every five minutes. The hourly sweep only ends lockdowns. No trigger is added (F7).
- **Q2. Lockdown raises open checks too,** not only new ones.
- **Q3. A teammate's Reject denies the check,** like a manager's (D34).
- **Q4. The dashboard is for Jira admins** for now.
- **Q5. LLM payment: pending your decision by 12 Dec. Planned both ways:**
  - **With payment:** the `llm` module goes in the 13 Dec manifest batch (it makes a major version, so it rides with the other Phase 3 changes), and the cue reader is built on 17 Dec with the evaluation set. The phrase list stays as the fallback.
  - **Without payment:** no `llm` module and no major version for it. The phrase list is the cue reader. The write-up says so, and the evaluation set reports rules plus phrase list.
- **Q6. The graph is dropped as the source of "owner active in the last hour"** (F3). The signal stays "not available". A Jira-only version, read as the app, may come later, after its JQL is checked in the docs.
- **Q7. Journey 3 runs in Rovo chat** (F1). Automation is optional and shows only that the agent reports "unverified".
- **Q8. The vouch on a site with no teams:** the empty state plus a "create a team" line in the instructions. No made-up shortlist, not even on demo checks.
- **Q9. `start-check` may also send manager approval.** It only asks for proof.
- **Q10. The dashboard's days follow the admin's fallback time zone** (default UTC).

**PLAN.md changed to match** (the list at the end of PHASE3-PLAN section 13):
- section 5: Automation is read-only for the agent (F1); the skill teaches only Countersign's own agent, and other agents learn from the action descriptions (F9);
- section 6: the radar runs on events;
- the module table: the agent row, the skill row, `app.rovo`, and the scheduledTrigger row (retention and privacy fold into the hourly sweep);
- the Account activity signal, its risk row and the Teamwork Graph bonus row: `atlassianUserWorkQuery` dropped (F3);
- journey 3 in Rovo chat;
- the risks table: rows for F1, F2 and F4.

PLAN.md is also back to LF line endings.

### What was built (step 4, build order steps 1 to 5)

**[P8], as I read your instruction.** Build-order step 5 ("sending, the portal dispatch, approve and reject, and the panel section, written for outcome A") is built. The send raises the manager's request with the same call as owner checks (`postConfirmationRequest`). None of the outcome branches is built: B, B1 and B2 (the scope and P8b), C (approval in the issue panel), and D or E. Removing P8's probe code also waits for the result.

1. **Migration v006:**
   - `factors.approver_account_id` and `factors.slot`;
   - `checks.cant_sign_in_at_ms` and `checks.demo`;
   - `directory.phone_set_at_ms` and `directory.manager_set_at_ms`;
   - a unique index `uq_factors_check_type_slot (check_id, type, slot)`, created with `CREATE UNIQUE INDEX IF NOT EXISTS`.
2. **D40 in full:**
   - **Per-person entries:** `directory.manager_changed`, `directory.privileged_changed` and `directory.phone_changed`. They carry refs and masks only, and their ids are deterministic (`{type}:{importId}:{personRef}`). A number that changes but keeps the same last digits is still recorded, with `sameLastDigits`.
   - **The row first, then its entries,** so a retry rewrites nothing and repeats no entry. The summary is `directory.imported:{importId}`.
   - **The import runs on a queue** (consumer `directory-consumer`, function `directory-fn`, `timeoutSeconds: 900`):
     - the resolver checks, looks people up and encrypts the numbers;
     - the job is stored with `setSecret` in 100-row pieces, ciphertext only;
     - a 600-second budget per run, with a continuation event;
     - progress every 10 rows.
   - **One import at a time.** A KVS lock taken with `FAIL_IF_EXISTS` (one-day TTL) blocks a second import. Removal takes the same lock.
   - **The admin page** shows "Import running: X of N people written.", polling every two seconds. After 10 minutes with no progress it shows "The import stopped ... Resume it." The hourly sweep resumes a stalled import too.
   - **The baseline:** one `directory.baseline:{ref}` entry per row, queued after migrations. Imports are refused until it is done. It marks the initial import only if the directory had rows.
   - **`directory.removed`** now carries the old manager's ref, the privileged flag and the masked number.
3. **"Caller can't sign in" (D33):**
   - **Mark and Clear,** each with its own ledger entry (`check.cant_sign_in` and `check.cant_sign_in_cleared`).
   - **Panel order:** while marked, manager approval, then callback, then the owner check, with the tripwire note.
   - **No effect on risk:** no score, tier or reconcile change.
4. **The approval core** (`src/core/approval.ts`):
   - the separation rules for sending and answering;
   - at most two approvals per check;
   - the portal views and the D35 text;
   - reconcile voids an approval when the manager on file has changed. The directory is read only while an approval waits, and a failed read never voids;
   - proof names the manager when they rejected.
5. **Sending, the portal and the panel:**
   - **Send** (`sendManagerApproval`):
     - it refuses, with a ledger entry, the subject (D23), a manager who is the sender or who raised the original request, no manager on file, a final check, one already waiting, and both used;
     - the slot is claimed by the unique index, so a double click gets "Someone else just sent a manager approval";
     - **a refused raise** voids the factor, releases the slot and ledgers `manager_approval.failed` with the HTTP status and JSM's i18n key only;
     - **a failed link** adds the orphan note, closes the request and releases the slot;
     - **success** ledgers `manager_approval.sent` with the approver's ref.
   - **Cancel:** with a reason; a cancelled approval still counts as one of the two.
   - **Portal:** the panel shows the approval view first, else the owner view:
     - only the approver sees the question;
     - Approve needs both attestations, checked on the server;
     - Reject finishes the factor, then denies the check.
     - Owner actions refuse an approval factor, and approve and reject refuse an owner check.
   - **D29:** a reporter change on the manager's request is compared with the approver, not the subject.
   - **The agent panel:** the Manager approval section in its eight states, the cancel form, the denial banner naming the manager, and the demo banner.

**Tests:**
- 669 pass (516 before this work), with lint and typecheck clean.
- 40 mutation checks: each breaks one rule (the type dispatch both ways, every separation rule, the attestations, the slot limit and its release, the manager-changed void, the D42 threshold and its "unavailable" case, the initial-import exemption, deterministic ids, the import lock, the baseline gate, reject order, no Jira text in the ledger, and others). A test caught every one. Three needed a stronger test first.
- `forge lint` wasn't run: the CLI needs `forge login`.

### Choices made while building (each easy to change; tell me if you disagree)

1. **Stale answers aren't ledgered.** The plan said every refusal writes `approval.refused`. Every send refusal does. For answers, the ones from a stale page aren't ledgered (already answered, check closed, expired), nor is a missing attestation, which the panel itself prevents: they are a double click or an old tab, not an attempt. Answers by the wrong person or after a manager change are ledgered.
2. **The send button for the subject.** As with the owner check (D23), the button doesn't hide itself from the subject; the server refuses with the D23 message and ledgers it.
3. **Fail closed on the creator.** If Jira can't say who raised the original request, a send or an approve is refused rather than skipping the rule.
4. **One ledger entry per toggle.** "Caller can't sign in" entries are keyed by time, so marking, clearing and marking again gives three entries.
5. **A reject has its own id.** Its entry is `manager.rejected:{factorId}`, not `check.denied:{checkId}`, so the ledger says who denied and with which approval.
6. **The D35 text names no break-glass.** It reads "... A Jira admin can add one on the Countersign admin page, under Directory." A test forbids "break-glass" anywhere in `src/` (1.1.3).
7. **A small race at approval time.** The manager on file is read, then the factor is passed. An import that changes the manager in between can let that one approval through. Reconcile won't undo a passed factor. The window is a few milliseconds. **Fixed after your review:** see "Step 4 review fixes", fix 1. The window was wider than stated: a Jira read sits between the two steps.
8. **The unique index is the concurrency guard.** A NULL slot (owner checks) never collides. A failed send sets its slot back to NULL. `CREATE UNIQUE INDEX IF NOT EXISTS` is MySQL-compatible DDL that TiDB accepts, but the site hasn't run it yet.
9. **Checks and factors fail during the upgrade window.** **Changed after your review:** see "Step 4 review fixes", fix 2. Between the deploy and **Run upgrade now**, reads and writes of checks and factors name the new columns and fail, as in earlier releases. So press **Run upgrade now** straight after the deploy; a request raised in between may need **Assess now**. The directory keeps working: `getDirectoryEntry` reads only its old columns, and the D42 time is read separately (`getDirectoryTimes`), as "not available" when the read fails.

### Doc pages relied on (step 4)

- **Async events API** (`event.body`, `timeoutSeconds` up to 900 on the function): https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/
- **Async events limits** (50 events and 200 KB per push): https://developer.atlassian.com/platform/forge/limits-async-events/
- **Consumer module** (`key`, `queue`, `function`): https://developer.atlassian.com/platform/forge/manifest-reference/modules/consumer/
- **App versions** (a new consumer is not a major change): https://developer.atlassian.com/platform/forge/versions/
- **KVS encrypted storage** (`setSecret` up to 128 KiB; `keyPolicy: 'FAIL_IF_EXISTS'`; `ttl`): https://developer.atlassian.com/platform/forge/storage-reference/kvs-api-secret/
- **KVS and Custom Entity Store limits**: https://developer.atlassian.com/platform/forge/limits-kvs-ce/
- **Forge SQL schema and migrations** (MySQL-compatible `CREATE`, `ALTER`, `DROP`; idempotent DDL recommended): https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/
- **UI Kit Checkbox** (`label`, `isChecked`, `onChange`, `isDisabled`; checked with get-ui-kit-component-reference): https://developer.atlassian.com/platform/forge/ui-kit/components/checkbox/

---

## 2026-12-08: Phase 2 step 3 (probe P8 built), and D41 agreed

Not yet deployed. No scope, permission, egress or module change, and no migration, so a deploy is enough: no **Run upgrade now**. The site script is P8-0 to P8-6 in TESTING.md.

### D41 agreed (decided by you, 8 Dec)

- **+30** when the subject's number on file was set in the **last 14 days**.
- **Only the initial import is exempt:** the first import after install, or, on a site that already has a directory when step 5 ships, the baseline recorded then. Everything else counts, a new row added with a number included.
- **The callback still counts while the number is fresh (decided by you, 8 Dec).** The +30 already makes the request Elevated (two factors), so a fresh number can never be the only proof. Refusing the callback would lock out people who really did change phones.
- PLAN.md no longer marks D41 as proposed.

### Probe P8: confirmation requests for managers (built; not yet run)

**The question.** Step 4 raises the manager's confirmation request as the app, on the manager's behalf, on the hidden confirmation type (D1, D34). P2 only proved that for Olivia, a licensed Jira user who was already an ITH customer. P8 asks three things for a person who is (a) already a customer of the service project, (b) not a customer, (c) a licensed agent:
1. Will Jira raise the request?
2. Is that person the reporter?
3. When they open it in their help center, does the `owner-check` panel show, and does its resolver see them as the person it was raised for?

Case (a) with a portal-only customer also covers open item 3 (D3: the panel with `accountType=customer`).

**What it does.**
- The person is resolved exactly as the directory import resolves people (`lookUp`, now exported from `src/forge/directory.ts`).
- It raises through `postConfirmationRequest`, the same call and field filling as owner checks, on the confirmation type from the policy. The only difference is the wording: "Countersign test request (P8)".
- It sets the same `countersign-confirmation` property, with the value `{ v: 1, probe: 'P8' }`, so the same display condition and panel apply.
- It reads the request back to compare its reporter with the person.
- The result goes to KVS (`probe:p8`, at most 12, 30-day TTL), not the ledger. The admin page lists it: the case, the person, Jira's account type, a link to the request in the help center (`_links.web`) or the refusal, and whether the reporter is the person.
- **On the portal,** a P8 request has no check, so the owner view is `none`. In development only, the resolver then looks the request up in the P8 results. The panel says "You are the person it was raised for: Yes/No" and shows the viewer's account type from the resolver context. It shows the type and never branches on it (D3). A probe failure never breaks the panel.
- **Close P8 requests and clear results** closes each raised request as the app (`closeConfirmationRequest`, outcome `other`). One already in a done status counts as closed. Any it can't close is named.
- **Logs** carry the case, the issue key, Jira's account type, the status and JSM's i18n key. They never carry an account id, an email or JSM's error text, which can name the person: the text is shown on the admin page only, with ids and emails redacted.
  - `P8 raise ok case=b issue=ITH-40 targetType=customer reporterIsTarget=yes property=ok ms=...`
  - `P8 raise refused case=b targetType=customer status=400 i18nKey=... ms=...`
  - `P8 portal view issue=ITH-40 case=b isTarget=yes viewerKnown=yes accountType=customer`
  - `P8 close issue=ITH-40 ok`

**What the outcome would mean.**

| Outcome | Meaning | Next |
| --- | --- | --- |
| All three raise, the reporter matches, and the panel shows "Yes" | Step 4 needs no new scope | `report:personal-data` ships on its own before submission (your decision of 7 Dec) |
| (b) is refused because the person isn't a customer, in either customer setting | Step 4 must add the manager as a customer first. Add customers (`POST /rest/servicedeskapi/servicedesk/{id}/customer`) needs `manage:servicedesk-customer` **and** the Service desk administrator permission | I stop and bring you the scope change: `manage:servicedesk-customer` with `report:personal-data`, one major version. After it, probe P8b checks that the app account may add customers |
| (b) is refused only when ITH is restricted to added customers | The same as the row above, because judges' sites may be restricted | The same as the row above |
| A request is raised but the panel doesn't show for some account type | Something new about the display condition or `unlicensedAccess` | I bring you the result and the logs before anything is built |

**Your setup (8 Dec).** The (b) account is **Max Manager**: invited as a customer of TALLY only, never of ITH, and he has never raised an ITH request.

**Code (product behaviour unchanged).**
- `raiseConfirmationRequest` is now `postConfirmationRequest` (returns Jira's answer as it is), then parse.
- The owner-check wording moved to `ownerCheckRequestText` in `src/core/ownerCheck.ts`.
- `readCreatedRequest` and `readJsmError` are in `src/core/jsm.ts`; the created request now also carries `webUrl`.
- `setConfirmationProperty` accepts the probe's value.
- `accountTypeFromContext` (`src/forge/context.ts`) is for P8's log line and notice only.
- The P7 text on the admin page now says it needs `report:personal-data`.
- Probe code: `src/core/managerProbe.ts`, `src/forge/managerProbe.ts` and the P8 block in `src/ui/admin-page.tsx`, all marked PROBE P8 and removed when step 4 ships. `src/core/jsm.ts` stays.

### Plans written: step 4 and Phase 3 (8 Dec; nothing built)

- **`docs/STEP4-PLAN.md`:** "Caller can't sign in" and manager approval, D40 in full, the plan for each P8 outcome, and questions Q1 to Q6. Q4 proposes **D42**: a recent manager change adds +30, like D41.
- **`docs/PHASE3-PLAN.md`:** the Rovo agent, actions, skill and MCP; the Teamwork Graph vouch; the radar; the dashboard; the unscheduled cue reader; probes P9 to P12; a 13 to 16 Dec build order; questions Q1 to Q10.

**Platform findings from the docs** (not yet tested on the site; each plan lists its pages):

| Finding | Effect |
| --- | --- |
| Agents run from Automation don't invoke CREATE, UPDATE, DELETE or TRIGGER actions (Action module). | The agent can't start a check from an Automation rule. Journey 3 moves to Rovo chat. |
| `api.asUser()` is only available in modules that support UI Kit (requestJira). | Rovo actions may not be able to check the caller's own permissions. Probe P9 tests it. The as-app fallback (Get bulk permissions with `accountId`) needs *Administer Jira* to check other users. |
| The Teamwork Graph can be called only as the current user, never as the app (requestTeamworkGraph). | The "owner active in the last hour" signal can't use the graph at scoring time. The vouch shortlist runs as the agent. |
| Teamwork Graph scopes need an org admin to install, and admins can switch each scope off. | The vouch must degrade cleanly. PLAN.md already names the org-admin prerequisite. |
| New apps can't send raw Cypher; curated queries (`atlassianUserInTeams`, `atlassianTeamMembers`) need no registration. | The vouch uses curated queries only. |
| A `rovo:skill` reaches only the Forge agents that list it. | Other agents learn the protocol from the action descriptions. |
| `rovo:mcp` and `rovo:skill` apps need `app.rovo` metadata from 5 Jan 2027. | Add it in Phase 3. |
| `kvs.setSecret` values are limited to 128 KiB. `keyPolicy: 'FAIL_IF_EXISTS'` refuses to overwrite a key. | The step 4 import job is stored in 100-row pieces, and its lock uses `FAIL_IF_EXISTS`. |

### Doc pages relied on (P8)

- **JSM REST API, Create customer request** (`POST /rest/servicedeskapi/request`; `raiseOnBehalfOf` "is not available to Users who have the customer permission only"; 201 carries `_links.web`; 400, 401 and 403 bodies carry `errorMessage` and `i18nErrorMessage.i18nKey`; scope `write:servicedesk-request`, held): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
- **JSM REST API, Add customers** (`POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer`; needs `manage:servicedesk-customer` and the Service desk administrator permission; not called by P8): https://developer.atlassian.com/cloud/jira/service-desk/rest/
- **JSM REST API, Get customer request by id or key** (`read:servicedesk-request`, held; checked with get-api-required-scopes): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
- **Portal request detail panel** (`unlicensedAccess`: `customer` and `unlicensed`; context `request.key`): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-service-management-portal-request-detail-panel/
- **Access to Forge apps for unlicensed users** (the resolver context's `accountType`: licensed, unlicensed, customer or anonymous): https://developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-users/
- **KVS `set` with `ttl`** (days, at most a year; expired data can linger up to 48 hours): https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/
- **UI Kit Textfield, RadioGroup, Link, DynamicTable, User and Lozenge** (props checked with get-ui-kit-component-reference): https://developer.atlassian.com/platform/forge/ui-kit/components/

---

## 2026-12-07: Phase 1.1.3 (fixes from the 2.9.0 re-test), the P7 result, and D40 and D41

Not yet deployed. No scope, permission, egress or module change, and no migration, so a deploy is enough: no **Run upgrade now**. The re-test scripts are R8 to R15 in TESTING.md.

### The P7 result: the privacy API needs `report:personal-data` (finding; your decision recorded)

**What happened (P2-2 on 2.9.0).** The panel showed "P7 failed: UNKNOWN: {}". The only log line was `P7 privacy probe failed ms=294: UNKNOWN: {}`.

**Why the error was empty.**
- In `@forge/api` 8.5.1, `privacy.reportPersonalData` (`out/privacy/index.js`) calls `Promise.reject(resp)` when `/app/report-accounts` answers anything but 200 or 204. It rejects with the raw HTTP response, not an Error.
- A response has no own fields and no `code` or `message`, so `describeError` printed `UNKNOWN: {}`.
- It wasn't refused by the Forge proxy. A proxy refusal throws a `ProxyRequestError` that carries a status and a message (`out/api/fetch.js`, `handleProxyResponseErrors`). So the call reached Atlassian's endpoint, and the endpoint refused it.

**The cause, almost certainly.**
- The Forge scopes page lists `report:personal-data`: "Enables the User privacy API". The app doesn't hold it.
- **This corrects the Phase 1.1 finding** "Privacy API: no scope listed", which rested on the Privacy API page alone; that page doesn't mention the scope.
- No doc describes different behaviour in the development environment. The user privacy guide only asks vendors to test with its two published accounts, which P7 does.
- **R14 confirms the status on the next run.** B7 below logs it. 401 or 403 confirms the scope; anything else would mean another cause, and I'll bring it to you.

**Decided (you, 7 Dec): add `report:personal-data`.**
- If P8 needs `manage:servicedesk-customer`, both scopes ship in the same major version, so sites approve once.
- If P8 needs no scope, `report:personal-data` is added on its own before submission.
- Either way, I tell you before the manifest changes (rule 4). The manifest is unchanged in 1.1.3.
- **Until the scope ships:**
  - P7 is expected to fail with 401 or 403.
  - The weekly personal-data job (D39) isn't built.
  - Erasure through `people_refs` already works when it is triggered.

### Phase 1.1.3 changes (B1 to B8)

1. **B1: no code entry when there is nothing to enter a code for.**
   - Code entry shows only while the request and the check are open, and an owner check is waiting or can still be sent.
   - So after the owner check passed, or with 2 of 2 used and none waiting, it is hidden.
   - Code: `panelControls` in `src/core/panelView.ts`, which replaces `showCodeEntry`.
2. **B2: status names in gate entries.**
   - The validator only receives status ids (workflow validator page), so the gate-events consumer looks the names up when it writes the entry. The gate's fast path is unchanged.
   - Data keeps `transition: "10004->5"` and adds `fromStatus` and `toStatus` when they're found. A failed lookup is logged, and the entry is written with ids only.
   - The ledger shows "Waiting for support -> Resolved" when names are stored, otherwise the ids.
   - **Known limitation:** entries written before 1.1.3 keep ids; ledger rows are never rewritten.
   - Code: `getStatusName` in `src/forge/jira.ts`, `runGateEvent` in `src/forge/events.ts`, `transitionText` in `src/core/ledgerText.ts`.
3. **B3: no mention of break-glass** until it exists. All six messages now say what to do: withdraw the check with a reason, then cancel the request; or, for a failed read, try again in a minute.
   - The lockout result moved to `lockoutMessage` in `src/core/ownerCheck.ts`. It names the tier and score the check has after the lockout. It always did; "Elevated (40)" on a portal request was correct.
   - A test fails if anything under `src/` mentions break-glass. Delete that test when break-glass is built.
4. **B4: a stale "Owner check sent" goes away.**
   - A successful start returns its factor id (`ActionResponse.factorId`).
   - The panel hides that message once the factor is no longer waiting (expired, cancelled, passed, locked or denied).
5. **B5: a finished request is read-only.**
   - "Finished" means the request's status is in Jira's **Done** category (Resolved, Canceled, Closed).
   - The panel reads the status (`GET /rest/api/3/issue/{key}?fields=status` as the app) only when there is a check.
   - **What the panel shows:** a "Read-only" message, and no start, code entry, cancel or withdraw. Risk, proof, factors and the ledger stay visible.
   - **Server side:** the four agent actions refuse with "This request is {status}, so nothing can be changed in the Countersign panel. The ledger is the record." So a panel left open from before the request was resolved can't act.
   - **If the status can't be read,** the panel isn't made read-only and the action goes ahead. Read-only is a display rule; the gate stays the control.
   - **Assess now** is unchanged.
6. **B6: Diagnostics (P7) only in development.**
   - Already gated twice: the admin page renders it only when `getSetup` returns `isDevelopment`, and the `runPrivacyProbe` resolver checks `environmentType` again.
   - Tests now cover STAGING and PRODUCTION, where the privacy API is never called.
7. **B7: P7 logs the real error.**
   - `describeRejection` (`src/forge/errorDetail.ts`) reads what a rejection carries: class name, name, code, message, HTTP status, the headers `forge-proxy-error`, `www-authenticate`, `retry-after`, `x-failure-category` and `atl-traceid`, and the body.
   - `formatRejection` (`src/core/util.ts`) redacts account ids and emails before cutting the body to 300 characters and the line to 600.
   - **On 401 or 403,** the panel names the missing scope.
   - **`describeError`** now names the class, and the HTTP status if there is one, for anything that isn't an Error. Errors read as before.
   - P7's pass message no longer says "No scope was needed".
8. **B8: space at the bottom of the admin page.** The page, in all three states (loading, error, ready), sits in `<Box paddingBlockEnd="space.600">`.

### D40. Every change to a person's directory entry is ledgered individually (decided by you; built in step 4)

The directory is the trust root: it decides who can approve for whom (step 4) and which number gets the callback (step 5). An auditor must see each change and who made it, not just counts.

**Entries.** In each, the actor is the admin, and every person is named only by an opaque ref (D39).

| Event | Written when | Data |
| --- | --- | --- |
| `directory.manager_changed` | A person is added with a manager, their manager changes, or the manager is removed | `person`, `oldManager`, `newManager` (refs; null for none) |
| `directory.privileged_changed` | The privileged flag flips, or a new person is added as privileged | `person`, `old`, `new` |
| `directory.phone_changed` | The number on file is added, changed or removed (detected by its keyed hash) | `person`, `oldMasked`, `newMasked` ("•••• 43" or null). Never the number, its hash or its ciphertext. When old and new masks match, `sameLastDigits: true` records that the number still changed. |

**Rules:**
- **Removing a person:** `directory.removed` gains `oldManager`, `wasPrivileged` and `oldPhoneMasked`.
- **Event ids are deterministic** (`{type}:{importId}:{personRef}`), so a retried import adds nothing twice.
- **The counts-only `directory.imported` entry stays** as each import's summary.
- **Baseline.** When step 4 ships, write one `directory.baseline` entry per existing row, with its manager ref, privileged flag and masked number. Rows imported in steps 1 and 2 were only counted; without a baseline the trail would have a gap from the moment managers can approve.
- **Timeout risk.** A 200-row import can now write up to 600 entries, which risks the resolver's time limit. Step 4 moves the import's writes and entries to a queue consumer, and the admin page shows "Import running" until they finish.

### D41. A number on file set recently adds risk (proposed for step 5; the exemption rule is your decision of 7 Dec)

**Why.** A changed number on file is the exact attack the callback is meant to stop: the attacker gets the number changed, then answers the callback.

**Proposal.**
- **Signal `phone_recently_set`:** +30 when the subject's number on file was set in the last 14 days.
  - **Why +30:** it's the Elevated threshold, so on its own it makes a request need two factors, and a callback can never be the only proof. It matches "Callback number already seen for a different person" (+30).
  - **Why 14 days:** it covers the usual gap between getting a number changed and calling for a reset. A real phone change stops costing points after two weeks.
- **What counts as set (your rule):** any number written to the directory after the initial import. That covers:
  - a changed number;
  - a number added to a row that had none;
  - a **new row added with a number**.

  Social-engineering the admin into adding the victim with the attacker's number therefore scores.
- **What is exempt:** only rows from the initial import.
  - That is the first import after install, marked in KVS when it commits.
  - Or, on a site that already has a directory when step 5 ships (ours), the baseline recorded then.
  - Without the exemption, the first import would flag everyone for two weeks. Emptying the directory and importing again isn't an initial import, so everything in it counts.
- **Data:** step 5 adds a `phone_set_at` column to `directory`.
  - It is NULL for the initial import and the baseline.
  - It is set to the time of any later write that adds, changes or removes the number. A removed number makes the callback unavailable anyway.
- **When the signal is unavailable:** when the subject has no directory row, as with privileged.
- **The reason line** reads "Number on file set 3 days ago", with no digits.

**Still needs your agreement before step 5:**
- +30 and 14 days;
- whether the callback factor should also refuse to count while the number is that fresh.

### Doc pages relied on (1.1.3)

- **Workflow validator** (the function's argument has `transition.from.id` and `transition.to.id`; `from` is left out on create): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/
- **Jira REST API: Get status** (`GET /rest/api/3/status/{idOrName}`) and **Get issue** (`fields=status`): https://developer.atlassian.com/cloud/jira/platform/rest/v3/
  - Both need `read:jira-work`, which is held (get-api-required-scopes).
  - **The response schema couldn't be fetched:** the docs server disconnected during the build.
  - The code reads `name` and `statusCategory.key` (`done`), the same fields `toTransitionOptions` in `src/forge/jira.ts` already reads from transition targets on the site. R9 and R12 confirm them.
- **Forge scopes** (`report:personal-data` enables the User privacy API): https://developer.atlassian.com/platform/forge/manifest-reference/scopes-forge/
- **Privacy API:** https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/
- **User privacy guide** (report-accounts responses 200, 204, 400, 403, 429, 500 and 503; the test accounts): https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/
- **`@forge/api` 8.5.1 source in `node_modules`:**
  - `out/privacy/index.js` rejects with the raw response;
  - `out/api/fetch.js` throws `ProxyRequestError` on a proxy refusal.
- **UI Kit Box** (`paddingBlockEnd` takes space tokens): https://developer.atlassian.com/platform/forge/ui-kit/components/box/

---

## 2026-12-07: Phase 2 Part B, steps 1 and 2 (purpose keys, people refs, directory)

Not yet deployed. No scope, permission or egress change, and no new module. Two new migrations (v004, v005), so **Run upgrade now** is needed after the deploy. Steps 1 and 2 ship together, as you decided.

### Your review of the Part B plan (decided, 7 Dec)

- **Lockout path first.** Steps 1 to 6 and 12 are must-have, done by 12 Dec. Steps 7 (break-glass), 10 (ledger export) and 11 (setup wizard, which can become a checklist page) move to Phase 4 as slim versions if time allows. Steps 8 (in-person check) and 9 (Affected user and on-behalf requests) are cut and listed in PLAN.md as future work.
- **Deploys are batched:** steps 1 and 2 together, then 4 and 5 together.
- **P8:** if raising a request for a manager who isn't a customer needs `manage:servicedesk-customer`, I stop and tell you first. Your intent is to add the scope (fewer manual setup steps for judges), not the setup-rule workaround.
- PLAN.md's journeys, video table, "Must" list and roadmap were updated to match.

### D33. "Caller can't sign in" is recorded, not trusted (decided)

- An agent action, written to the ledger. It changes what the panel leads with (manager approval and a callback), never the proof rules: an impersonator will always claim a lockout, so the mark adds no points and waives nothing.
- The owner check is still offered as a tripwire. If the account isn't really locked out, the real owner sees "Someone asked the help desk…" and can answer "This wasn't me". An unanswered one expires as it does now.

### D34. What the manager confirms (decided)

- The portal text asks the manager to confirm they spoke to the subject over a channel they trust (not the number the caller gave), and that the subject asked for this. Approve or Reject; Reject means denied (your Q4).
- The manager can't be the subject or the requesting agent. Manager approval and the callback must come from different people.

### D35. With no manager on file, manager approval isn't offered (decided)

The panel says why. A callback alone then meets only the Low tier; above that, the path is the break-glass override (Phase 4).

### D36. The lockout scene comes first in the video (decided)

PLAN.md journey 1 is now the lockout: "Caller can't sign in", manager approval and a callback to the number on file (the teammate vouch stays in Phase 3). The impersonation scene follows.

### D23-demo extended (decided)

**Amended 16 Dec (audit C12):** only on a demo check in one of the invented people's names. **Extended by D86:** there, one Jira admin may also ask for and approve an override.

On demo checks only, the judge may also act as the manager on file, so one person can run the lockout scene alone. Real checks keep every separation rule.

### D37. One key per purpose, derived with HKDF (decided; your Q3)

- **Phone encryption key** = HKDF-SHA256(ikm = COUNTERSIGN_CODE_KEY, salt = installationId, info = `countersign/phone-encrypt/v1`, 32 bytes).
- **Phone hash key**: the same, with info `countersign/phone-hash/v1`.
- **The code key is unchanged** (D16: HMAC-SHA256 of the installation id under the variable). So codes issued before the deploy still check for their 10 minutes, and no code-hash format or column changes.
- No key serves two purposes: the variable is only ever input to a derivation, and each derived key has one job. Each site gets different keys, because the installation id is the salt.
- Without the variable, phone numbers can't be imported (fails closed, with a message); rows without a number still import.
- Code: `src/core/keys.ts`, `getPhoneKeys` in `src/forge/secrets.ts`.

### D38. The directory and its CSV import (decided in your Q2; details decided here)

- **One row per person** (migration v005, table `directory`): manager, the number on file, the privileged flag, and the source (`csv`, later `demo`).
- **The number on file is stored three ways, never in clear text:**
  - encrypted with AES-256-GCM, with a fresh 12-byte IV each time, and the account id as additional data, so a number copied to someone else's row won't decrypt. Only step 5's logged reveal will decrypt it;
  - masked as "•••• 43" (the last two digits) for lists;
  - as an HMAC under the phone hash key, to compare numbers without decrypting (step 5).
- **The import.**
  - It's a CSV pasted on the admin page: a header line, then person, manager, phone, privileged. People and managers are emails or account ids.
  - At most 200 people and 64 KB at a time.
  - Every row is checked and every person found before anything is written: with any error, nothing is imported, and each problem is reported with its line number. Error text never repeats the value.
  - People not in the file stay as they are. A row can be removed on its own, and the removal is ledgered.
- **Finding accounts.** Lookups use Jira's user search as the admin running the import, so the emails they may see are visible.
  - Only an exact match on a visible email counts. A prefix match or a hidden email is refused, with "use the account id", because the directory decides who may approve for whom.
  - An account id is checked with Jira; apps and deactivated accounts are refused.
  - Emails are never stored or logged.
- **The ledger records counts only:** `directory.imported` with rows, added, updated, unchanged, with a number, with a manager and privileged. `directory.removed` names the person by their opaque ref (D39).
- **The privileged flag is now scored:** "Privileged target" +20, as PLAN.md's table says.
  - A person with no directory row shows the signal as unavailable ("isn't in the directory"), never as safe.
  - Checks are scored when they're created; a later directory change doesn't re-score open checks.
- Code: `src/core/directory.ts`, `src/core/phone.ts`, `src/forge/directory.ts`, `src/forge/sql/directory.ts`, the Directory section of `src/ui/admin-page.tsx`.

### D39. The ledger names people only by an opaque ref (decided; your Phase 2 change)

- **A new table, `people_refs`** (migration v004): one random UUID per account, created the first time that person acts. Two writers creating the same ref at once both end up with the row that won the unique key.
- **The ledger's actor column holds `ref:<uuid>` from v004 on,** instead of the account id. It is the same column, so no ledger schema change was needed. The hashed row is unchanged in shape, rows written before v004 verify as before, and exports stay verifiable without the app.
- **Erasing a person** sets their `people_refs.account_id` to NULL. The chain still verifies, and the panel shows "Erased person" for their entries. The weekly personal-data job that does this is built after P7.
- **Before v004 has run**, a write finds no table and stores the account id as before, with a warning in the logs, so actions keep working between the deploy and the upgrade. Any other error fails the write and the caller retries.
- **Known limitation:** rows written before v004 keep raw account ids.
- The agent panel resolves refs to people in one query.
- Code: `src/core/peopleRef.ts`, `src/forge/sql/people.ts`, `storedActor` in `src/forge/sql/ledger.ts`, `ledgerViews` in `src/forge/resolvers/agent.ts`.

### Probe P7 (built; run on 7 Dec: failed, see "The P7 result" in Phase 1.1.3)

- A **Run privacy probe (P7)** button in a "Diagnostics (development only)" section of the admin page. The section and the resolver check `getAppContext().environmentType === 'DEVELOPMENT'`.
- It calls `privacy.reportPersonalData` with Atlassian's two published test accounts (closed `5be24ba3f91c106033269289`, active `5be24ad8b1653240376955d2`), as the user privacy guide asks for testing.
- It passes if the closed test account comes back `closed`.
- The log line is `P7 privacy probe ok closedTest=... activeTest=...`, or `P7 privacy probe failed: ...`.
- If it fails with 401 or 403, or asks for a scope, the weekly job isn't built, and I'll bring you the result. No scope is added.

### Doc pages relied on (steps 1 and 2)

- Privacy API, `reportPersonalData`: https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/
- User privacy guide (test accounts, reporting cycle): https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/
- App context API (`environmentType`): https://developer.atlassian.com/platform/forge/runtime-reference/app-context-api/
- Jira REST API, Find users (`GET /rest/api/3/user/search`, `query` matches name and email prefixes, privacy controls hide emails; scope `read:jira-user`, held): https://developer.atlassian.com/cloud/jira/platform/rest/v3/ (Find users; Get user)
- Forge SQL query policy (no restricted syntax used; INSERT IGNORE then UPDATE instead of an upsert): https://developer.atlassian.com/platform/forge/storage-reference/sql-query-policy/
- UI Kit components used (TextArea, User, DynamicTable): https://developer.atlassian.com/platform/forge/ui-kit/components/

---

## Open items

1. ~~Phase 1: classifications, backfill and re-classification on mapping changes (D14).~~ Built in Phase 1; checked on the site through TESTING.md Phase 1.
2. ~~The display-condition probe (D4).~~ Done: P4 passed.
3. The portal panel tested with a portal-only customer account (D3). Still open: P8 case (a) raised ITH-43 for Gob, a portal-only customer, on 9 Dec, but his portal view was skipped (no inbox you can reach). On 9 Dec ITH-48 confirmed the panel for an unlicensed account holding the JSM customer role; the portal-only `accountType=customer` view is still untested.
4. Measure the validator's queue push and both paths' durations in the real build (D6, D14). Every validator call now logs `decisionMs` and `totalMs` with its path.
5. Confirm the asUser queue read works for the admin running the wizard (D12).
6. Phase 3: does the Forge agent appear in Automation's "Use Rovo agent" action (D13)? Do @mentions work (D8)?
7. ~~Your decision on an LLM payment method and spend cap (D9).~~ Decided 14 Dec: D57.
8. ~~Anchoring the ledger head outside the database (D16).~~ Partly done in 1.1: the head is anchored in KVS (D28). An anchor outside the app's own storage stays a possible later step.
9. ~~Probe P7: run on 7 Dec. The privacy API needs `report:personal-data`.~~ Closed 9 Dec: the scope shipped in 3.0.0 (D52), and P7 (R14) passes.
10. ~~Probe P8.~~ Ran on 9 Dec: outcome B (DECISIONS.md, 9 Dec). ~~Probe P8b.~~ Ran on 9 Dec on 3.0.0: B2, handled by D53. **Done 9 Dec (later):** D53 built and the probe code removed ("D53 built" above); not yet deployed.
11. ~~D41: whether the callback factor also refuses to count while the number on file is fresh.~~ Decided on 8 Dec: it still counts; the +30 already forces two factors. Refined by D48: if the manager on file is fresh too, only one of the two counts.
12. Your answers to STEP4-PLAN.md Q1 to Q6 (including proposed D42), before step 4 is built, and to PHASE3-PLAN.md Q1 to Q10 before 13 Dec.
13. Phase 4, audit finding 11: `check.rescored` can be lost when the signal is written and reconcile then fails. The next reconcile should write the entry once. Not built.
14. Phase 4, audit finding 14: raw error text (SQL or Jira, possibly with a duplicate-key value) reaches agents and admins (`agent.ts`, `admin.ts`). Map errors to fixed messages and log only the detail. Not built.
15. Confirm the finding 1 fallback (an unreadable original type is treated as sensitive), and check Jira's "from" value for a request-type change on the site (TESTING.md AF-1).
16. Audit B, site checks (TESTING.md AB-1 to AB-7): what the request lookup answers for an issue with no request type (D50); that Cancel on a denied or withdrawn check writes `gate.finished_passed`; the review label (D51).
17. ~~Audit B: denied or withdrawn checks closed before the audit B deploy recorded as bypasses.~~ Decided 9 Dec: a KVS cutover (D43 amended). Deployed in 3.0.0 (9 Dec); site test pending (AB-1 to AB-7).
18. ~~D47: requesters not in a non-empty directory can't be verified.~~ Decided 9 Dec: the panel says so explicitly, and demo data (step 12) puts every demo requester and the judge in the directory. Panel message deployed in 3.0.0 (9 Dec); site test pending (AB-1 to AB-7).
19. ~~**Core-flow blocker. Notifications:** no app-raised confirmation request had produced an email.~~ Resolved 9 Dec: the site's provisioning bot had disabled Outgoing Mail site-wide. Once it was enabled (13:12 UTC), ITH-50, raised as the app for Olivia, sent her JSM's "Request created" email. The [P8] build of D53 is unblocked. Setup needs Outgoing Mail and the desk's "Request created" notification on (PLAN.md). Still open: do judges' sites also come with Outgoing Mail disabled? (DECISIONS.md, 9 Dec, later.)
20. Test account: Max now holds the JSM Customer role, so he can no longer be the "not a customer" test account. Any later test that needs a manager without the role needs a fresh account: TESTING.md S4-14 does (and S4-15 needs an account with Jira access but no JSM role); each is skipped without one.
21. Phase 4: P7's log line prints `detail=x:` (a minified class name) instead of "Response:".
22. Phase 4: a panel poll mid-migration once showed "No ledger entries yet" on ITH-45 (fine after reload). Reads during a migration should show "upgrade pending".
23. Phase 4: the agent's, Max's and Olivia's Jira profile time zones are US Eastern. Fix them before recording the demo video.
24. Phase 4: clean up the invited `+owner` and `+olive` customers in ITH.
25. Phase 4: confirmation emails show the sender as "countersign", because ITH's sender-name setting uses the creating user's public name. For the demo, consider "Always display the portal name". The email body is JSM's generic "Just confirming that we got your request"; only the subject asks the person to act.
26. Phase 4: double-clicking the Countersign button in the issue view once rendered the panel twice. It didn't recur after a reload. It looks like a Jira UI race; the manifest sets no `allowMultiple`. Harmless: sends are slot-protected (AF-2).
27. Phase 4: the summary "Locked out after phone change, please reset MFA" scored no cue. It is another calm phrasing the phrase list misses, and evidence for the model reader (PHASE3-PLAN section 7).
28. Phase 4 (15 Dec): SEC-8 shows "Ledger entry: see the request" instead of a seq number.
29. Phase 4 (15 Dec): Manage apps shows "DEVELOPMENT BLOCKED – This app is blocked in some projects."
30. ~~Phase 4 (15 Dec): the callback reveal shows the number unformatted (+12025550101).~~ Fixed 16 Dec: it reads +1 202 555 0101.
31. Phase 4 (15 Dec): the agent's first answer on ITH-107 asked which request was meant, though the context was set.
32. Phase 4 (15 Dec): SEC-12 (from DS-3) is left after Remove demo data; remove it by hand.
33. Phase 4 (15 Dec): demo people get +5 for working hours because they have the site's default time zone.
34. Phase 4 (15 Dec): the purged panel hides **Ask Countersign**, so RT-2 step 6 picked the Countersign agent in Rovo chat.

### Audit C status (docs/AUDIT-2026-12-16-C.md, 16 Dec)

"Deferred" findings have no batch yet. Where the audit ranks one before the production deploy, its rank is given, so you can decide.

| Finding | Status | Note |
| --- | --- | --- |
| C1 | Fixed (batch 2) | D81. Migration v011. |
| C2 | Fixed (batch 2) | D82. Known limit: a few seconds before a change is marked (D80). |
| C3 | Fixed (batch 1) | D78. |
| C4 | Warning fixed (batch 1); detection deferred | The setup page names the transitions that skip the gate. Detection means judging a request soon after it moves, which is the C7 and C31 rework itself. |
| C5 | Fixed (batch 1) | Known limit: a security project shared with the desk. |
| C6 | Not reproduced: Low | Site test, 16 Dec: ITH-103 (an open check) was deleted at 12:59 UTC, and the sweeps at 13:46, 14:46 and 15:46 UTC logged no "Sweep could not search for done requests". `/search/jql` didn't fail on the deleted id. Still open: a deleted request leaves no ledger record (roadmap: the `avi:jira:deleted:issue` event). |
| C7 | Deferred | The rework: judge each completion by what was true at that moment. Was planned for batch 2, not in its final list. |
| C8 | Fixed (batch 2) | D83. Its site test is AC-15. |
| C9 | Fixed (batch 1) | One list of denial events. |
| C10 | Fixed (batch 2) | D83. |
| C11 | Fixed (batch 1) | |
| C12 | Fixed (batch 1) | Both halves. |
| C13 | Fixed (batch 1) | |
| C14 | Deferred | It changes scores on existing sites, so they must be told first. |
| C15 | Fixed (batch 2) | D84. Rows written before it keep their text. |
| C16 | Fixed (batch 1) | |
| C17 | Deferred | Needed before anyone relies on the lockdown, which is off by default. |
| C18 | Fixed (batch 2) | D85. |
| C19 | Deferred | Needed before anyone turns the lockdown on. |
| C20 | Deferred | The sweep reads at most 300 open requests a project, created in the last 7 days. Was planned for batch 2, not in its final list; no batch yet. |
| C21 | Fixed for checks with an override (D90); the rest deferred (audit rank 22) | The rest needs the C7 and C31 rework first. |
| C22 | Deferred | Needs its site test first. |
| C23 | Claim removed (batch 1); fix deferred | PLAN.md no longer quotes a capacity. The cheaper poll and four indexes need a migration (v013; v012 is the overrides table, D86). |
| C24 | Deferred | Low. |
| C25 | Deferred | Low. Each reveal is in the ledger with who made it. |
| C26 | Fixed (batch 2) | The message names the Create transition. |
| C27 | Deferred | Low. Open item 14. |
| C28 | Deferred | Low, and proven only in part. |
| C29 | Deferred | Low. Needed before the first real customer. |
| C30 | Partly fixed (batch 1) | The "Temporary settings" subtitle is gone. The rest is wording and small gaps. |
| C31 | Deferred | Part of the C7 rework. Was planned for batch 2, not in its final list. |
| C32 | Fixed (batch 2) | D82. Migration v011. |
| C33 | Fixed (batch 1) | |
| C34 | Fixed (batch 2) | D85. A copy of the head outside the app is not built. |
| C35 | Deferred | Low, and unconfirmed on a site. |
| C36 | Deferred | Low. |
| C37 | Claim removed (batch 1); fix deferred (audit rank 23) | About scale: the ledger is never trimmed, and the database limit is 1 GiB. The write-up claims no capacity. |
| C38 | Fixed (batch 1) | To confirm on the fresh site, 19 Dec. |
| C39 | Fixed (batch 1) | D79. Known limitation: the gate can't stop a reset made outside the gated transition. |
| C40 | Deferred (audit rank 23) | Low. About scripted abuse at scale. The write-up claims no capacity. |

---

## Doc pages relied on

- Portal request detail panel: https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-service-management-portal-request-detail-panel/
- Display conditions for Jira and JSM: https://developer.atlassian.com/platform/forge/manifest-reference/display-conditions/jira/
- Jira expression types (`CustomerRequestType.id` is a number): https://developer.atlassian.com/cloud/jira/service-desk/jira-expressions-types/
- Access for unlicensed users: https://developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-users/
- Workflow validator (Preview): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/
- Life-cycle events: https://developer.atlassian.com/platform/forge/events-reference/life-cycle/
- App versions (major and minor): https://developer.atlassian.com/platform/forge/versions/
- Forge SQL schema and migrations: https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/
- Packaging: https://developer.atlassian.com/platform/forge/manifest-reference/packaging/
- JSM REST API, create request: https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
- Jira REST API, get issue and get current user (scopes and `accountType`): https://developer.atlassian.com/cloud/jira/platform/rest/v3/
- Rovo modules: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-index/
- Rovo agent module: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/
- Remote agents in Jira: https://developer.atlassian.com/platform/forge/remote-agents-in-jira/
- Bridge `rovo` API: https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/
- Forge LLMs: https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api/, the pricing page https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/ and the limits page https://developer.atlassian.com/platform/forge/limits-llm/
- LLM module: https://developer.atlassian.com/platform/forge/manifest-reference/modules/llm/
- Developer Space billing: https://developer.atlassian.com/platform/forge/developer-space/billing-for-developer-spaces/
- Forge platform pricing: https://developer.atlassian.com/platform/forge/forge-platform-pricing/
- Jira admin page module: https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-admin-page/
- Jira events (issue created and updated payloads, `projectTypeKey`, changelog, `customFields` with `customFieldsStatus`): https://developer.atlassian.com/platform/forge/events-reference/jira/
- Product events, retrying a trigger by returning `InvocationError` (at most 4, `retryAfter` up to 900 s): https://developer.atlassian.com/platform/forge/events-reference/product-events/
- Trigger module (`filter` with `ignoreSelf`, `expression`, `onError`): https://developer.atlassian.com/platform/forge/manifest-reference/modules/trigger/
- Filtering product events with expressions: https://developer.atlassian.com/platform/forge/events-reference/product-events/
- Async events API (queues, `Queue<T>`, concurrency) and its limits (50 events per push, 500 a minute): https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/ and https://developer.atlassian.com/platform/forge/limits-async-events/
- `forge variables set` (`--encrypt`, `--read-secret-value`): https://developer.atlassian.com/platform/forge/cli-reference/variables-set/
- Environments and variables (redeploy after setting; not available in the snapshot context): https://developer.atlassian.com/platform/forge/environments-and-versions/
- Environment variable limits: https://developer.atlassian.com/platform/forge/limits-env-variables/
- App context API (`installationAri.installationId`): https://developer.atlassian.com/platform/forge/runtime-reference/app-context-api/
- Forge SQL limits: https://developer.atlassian.com/platform/forge/limits-sql/
- Jira expressions in JSM (issue properties, optional chaining): https://developer.atlassian.com/cloud/jira/service-desk/jira-expressions/
- Request channel property (KB): https://support.atlassian.com/jira/kb/using-the-request-channel-type-property-on-filters/
- KVS `set` with `keyPolicy: 'FAIL_IF_EXISTS'` and `ttl` (D28, D30): https://developer.atlassian.com/platform/forge/storage-reference/kvs-api/
- Privacy API, `reportPersonalData` (no scope listed): https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/
- User privacy guide for Forge apps (closed test account): https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/ (test accounts: active `5be24ad8b1653240376955d2`, closed `5be24ba3f91c106033269289`)
- Jira REST API, issue changelog (D27): https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/ (Get changelogs)
- Jira REST API, issue transitions with `expand=transitions.fields` (D31): https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/ (Get transitions)
- JSM REST API, request comments (`public: false`): https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/ (Create request comment)
- Scheduled trigger (`interval: hour`, up to 5 per app, no retries): https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/
- Consumer module (`function`, `timeoutSeconds` up to 900): https://developer.atlassian.com/platform/forge/manifest-reference/modules/consumer/
- UI Kit components used (Textfield, TextArea, RadioGroup, Select, Modal, User, DynamicTable, Lozenge, SectionMessage): https://developer.atlassian.com/platform/forge/ui-kit/components/
