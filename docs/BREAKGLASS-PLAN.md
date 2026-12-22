# Break-glass: the two-person override (Phase 4)

Status: approved 16 Dec 2026, every recommendation as written, plus the demo exception in question 2. **Built 17 Dec** (DECISIONS.md, D86 to D91); the site run is pending.

## Context

Sometimes a genuine person can't be verified in time: they are locked out, their manager is away, and there is no number on file. Today such a request can only be cancelled. PLAN.md promises a two-person override (lines 113, 119, 179, 372, 373) and describes it as if it existed. This plan settles how it works before any code.

The rule behind every answer: **an override is an exception on record, never proof.** The check stays unverified, security always hears, the real owner can still say no, and any doubt leaves the gate shut.

### Where this differs from earlier decisions

| Earlier | Decided now | Question |
| --- | --- | --- |
| PLAN.md:179: the second person comes "from the security group" | Jira admins first; a group can follow | 1 |
| Q10 (5 Dec): an override lasts 60 minutes | 30 minutes | 4b |
| Q10: overriding a denied check is possible and alerts | Refused | 4c |
| Runbook: the gate is on every transition into a Done status | Leave it off one transition, "Execute reset" to "Reset done" | 4e |

## Question 1. Who may ask, and who may approve?

**Ask: an agent who may work on the request,** through the existing `guardVerifier` (`src/forge/actions.ts`): not the subject, and holding `TRANSITION_ISSUES`. Portal customers can't.

**Approve: a Jira admin,** checked on the server at the click with `isJiraAdmin()` (`src/forge/jira.ts:728`).

| Option for approver | Call | Scope | Verdict |
| --- | --- | --- | --- |
| **Jira admin** | `GET /rest/api/3/mypermissions` as the user | `read:jira-work`, held | **Decided.** Already used for every admin page |
| A chosen group | `GET /rest/api/3/myself?expand=groups` or `/user/groups`; picker: `/groups/picker` | `read:jira-user`, held | Later, if wanted. No new scope. A little more work (question 9), and needs a site probe |
| Listing a group's members | `GET /rest/api/3/group/member` | `manage:jira-configuration`, **not held** | Not needed: we only ask about the person clicking |
| A project role | `GET /rest/api/3/project/{key}/role/{id}` | `read:jira-work`, held | No. Project admins control their own roles |

- For admins: nothing to configure, and no setting an attacker could point at a group they belong to.
- Against: Jira admins are often IT, not security, and a small site may have one. With one admin, that admin can't ask and approve, so someone else must ask.
- A group can be added later as a minor version.

**1b. Off by default.** A switch "Allow overrides" on the setup page, off, and refused until a security project is chosen. An update doesn't open a new route by itself. Cost: a site that needs it at 3 am must have turned it on before. Changes go into `policy.changed`.

## Question 2. Who must be different people?

The asker, the approver, the subject and the manager on file are four different accounts. Checked when asking and again when approving.

| Approver may not be | Asker may not be |
| --- | --- |
| The asker, the subject, the manager on file | The subject, the manager on file |
| The person who created the request, or its current reporter | |
| Anyone who approved, vouched, sent a check or recorded a callback on this check | |

- A manager who is also an admin uses manager approval instead: it is real proof.
- If the directory or the creator can't be read, the answer is no. If there simply is no manager on file, it goes ahead and the approver is told.
- **Left over:** an admin who controls a second agent account can play both parts. That isn't a new weakness: the same admin can edit the workflow or switch to Monitor. Here they also leave a security request and a notice to the owner.

**2b. The demo exception** (your addition, 16 Dec). On a demo check in an invented person's name, one Jira admin may both ask and approve, and the 10-minute wait is skipped. A single judge can then see an override end to end.

- The test is `onePersonMayPlayAll` (`src/forge/kvs/demo.ts`), as for manager approval (C12). If it can't be read, the ordinary rules apply.
- In the demo the judge raised the request and is Dana's manager on file, so for this one check the manager, creator and "already took part" rules are relaxed too, for asker and approver alike.
- Everything else stays: the approver must be a Jira admin and never the subject, the switch must be on with a security project chosen, an owner check must have been sent, both ticks and the reason are required, and the refusals in 4c hold.
- Marked as demo: the panel says "Demo: one person asked and approved. In production a different Jira admin must approve." Every `override.*` entry has `demo: true`, and `samePerson: true` when one person did both. The security request says it is a demo.
- It works in two of the four scenarios: the lockout (Dana) and the AI agent (Tomas). The owner's seat is a real account, and the fourth is bank details, so both keep the ordinary refusals.
- Demo checks never count in live numbers, so a judge's override doesn't move the "Overrides" tile or coverage. It shows in the panel and the ledger.
- If a judge denies Dana's check first, the 7-day rule in 4c refuses her override. Remove and reload the demo data, or use Tomas.

## Question 3. Where does it happen?

Only in the agent panel on the request, signed in, with the account from `context.accountId`. Comments never count.

- The approver sees the reason, the tier and score with their reasons, what was tried, this person's denied, locked or withdrawn checks and overrides in the last 30 days, and whether the owner was told.
- Approve needs two ticks, checked on the server: "I confirmed the need myself, not only through the agent who asked" and "I know nobody has confirmed who this person is". In the demo exception the first tick reads "I confirmed the need myself".
- **No Rovo action, skill or MCP tool asks for, approves or mentions a live override.** `get-status` keeps saying `verified: false`. After use it says "completed by an override, never verified". A test pins the manifest's actions and tools.
- Trade-off: the app can't page an admin. The agent must reach one, who needs permission to see the request.

## Question 4. What does it unlock?

**4a. One pass of the verified gate, for one request.** The row is bound to the check, subject, request type, tier at approval, asker and approver. The gate also compares `user.accountId` from the validator, so **only the asker can use it**: an Automation rule or an AI agent on another account is blocked. An AI tool signed in as the asker counts as the asker. If a shift changes, ask again. At most two asks per request, one use.

**4b. How long.** An ask waits 2 hours; an approval lasts **30 minutes**. The asker is at the keyboard, so 60 only lengthens the exposure.

**4c. What it can override.** Only an **open** check.

| State | Override? | Why |
| --- | --- | --- |
| Open, proof missing | Yes | The case this is for |
| Denied ("This wasn't me", a manager's or teammate's reject, "didn't ask" on a callback, an impersonation report) | **Never** | Someone with standing said no. An override here is the attack |
| Locked after wrong codes | Never | D17: withdraw, then cancel |
| Withdrawn, purged, proof expired | Never | Raise a new request (D81) |
| Still assessing, or storage unreadable | Never | Nothing to judge yet |
| Cancel (finished gate) | Not affected | |

- **Denied, cancelled, raised again:** also refused if the same person has a check denied in the last 7 days on any request. Cost: an agent can block overrides for someone with a false report. Normal verification still works, and the report is on record.
- **Bank details (money movement): never.** A late payment can be put right; a payment to a thief often can't. The cost is that a real payroll emergency waits for proof.

**4d. What must come first.** An owner check was sent on this request (it has a confirmation request) at least **10 minutes** ago. The real owner then knows, and a caller saying "right now" has to wait. No subject, or no confirmation type set up, means no override.

**4e. Two gated steps.** The safe runbook gates "Execute reset" and then "Reset done", which an Automation rule performs. A single-use override is spent on the first, so the rule would be blocked after the reset has run.

| Option | Effect |
| --- | --- |
| **Change the runbook (decided)** | No gate on "Execute reset" to "Reset done" only: you can't be in "Execute reset" without passing the gate. A site that keeps it needs a second ask |
| Let one override cover the next step too | No workflow change, but no longer "one transition", and it depends on the queue being quick |

## Question 5. How does it fit D81 to D85?

- **D81 (expiry):** an override never makes a check verified and starts no 72 hours. Reopening the request later finds the gate shut.
- **D82 (reporter or type changes):** either change **ends the override for good**, even if it is changed back. `onRequestTypeChanged` moves an unanswered check to the new type and clears its mark, so the marks alone aren't enough: the gate also compares the stored type and subject with the check's.
- **D24 (tier):** if the tier rises after approval, a lockdown included, the override stops working. If the check becomes verified, denied, locked or withdrawn, it ends.
- **D80:** the gate stays storage-only. The few seconds before a change is marked apply here too.
- **D83:** the sweep gets one more part, "Overrides": end old ones, write missing entries, retry notices. It can never open the gate.
- **D84, D85:** see question 6. The verifier's claims don't change.
- **Known limit:** editing the request's text after approval isn't noticed, as with a verified check today.

## Question 6. Where does the reason go?

20 to 500 characters. The ledger keeps `reasonLength`. The text goes into an internal comment (`addInternalComment`), as in C15.

- Unlike D84, **if the comment fails, the ask fails.** A written reason is the point of it.
- For the approver, the text waits in KVS as a report's reason does (`putReportReason`), because others can edit a comment. It is deleted once decided.
- The security request says where the reason is and doesn't repeat it.

## Question 7. What happens, and who is told?

| Step | Ledger | Told |
| --- | --- | --- |
| Asked | `override.asked` | **Security request, every time.** Owner notice. Internal comment |
| Approved or refused | `override.approved`, `override.refused` | Comment on the security request |
| Used | `gate.passed` (reason `override`), `override.used` | Comment on the security request, second owner notice |
| Used twice | `override.reused` | Comment on the security request, marked urgent |
| Withdrawn, expired, ended by a change | `override.withdrawn`, `.expired`, `.voided` | Panel |

- **Security at the ask, not the approval.** If the request can't be created, nothing can be approved, so no override is ever silent. Cost: refused asks also reach security, which is useful in itself. `ensureSecurityRequest` (`src/forge/securityRequest.ts`) makes it exactly once, and it states how many overrides there were in the last 7 days.
- **The owner's notice** is a public comment on the confirmation request they already have (`write:servicedesk-request`, held), because "This wasn't me" is on that page. It is best effort, and the approver sees if it failed. `/issue/{key}/notify` needs no new scope either, but has no button.
- **"This wasn't me" must stay available** once an override has been asked for, even after the check expired or the request is Done. This is a slice of C21, limited to checks with an override, so it doesn't need the C7 and C31 rework. Pressing it denies the check, shuts the gate and runs the impersonation response.
- **Panel:** asked, approved (with the time left and "only the agent who asked can complete it"), and a warning banner after use: "Completed by an override. Nobody confirmed who this person is."
- **Dashboard:** the tile "Overrides" counts used ones and replaces "not available in this build". Coverage counts them as completed without verification, so overrides lower it.
- **Radar:** not counted, and no new rule now. Security hears about each one already, and with the lockdown on, two real emergencies could push every open check to Critical. A burst rule can come after C17, C19 and C36 are fixed.
- **Bypass detection:** the check stays open, so the sweep would call the completion a bypass. It is excused only for the first move into Done after the use. A later reopen and completion is judged afresh, and nothing stops the sweep watching it (the lesson of C7).

## Question 8. What can go wrong?

Forge SQL has no transactions, so every step is one conditional `UPDATE`, and **the gate opens last**.

- Ask: insert the row, then comment, security request, ledger, and only then `asked`.
- Approve: `asked` to `approving`, then ledger, then `approved` with its end time. The gate accepts only `approved`.

| Case | Result |
| --- | --- |
| Two admins approve at once | One `UPDATE ... WHERE status = 'asked'` wins. The other is told it was already decided |
| Two asks at once | The unique key (check, slot) lets one in |
| Approve after the ask expired | The end time is in the `WHERE`. The gate compares the approval's end time with its own clock |
| "This wasn't me" during approval | The approve statement also requires an open, unchanged check. The gate reads the check's status before it looks at any override |
| A crash halfway | The gate stays shut. The same admin can press Approve again, or it expires. No background job finishes an approval |
| The approver loses admin rights later | Can't be rechecked: `/permissions/check` as the app answered 403 (P9, 14 Dec). The 30 minutes limit it, and any Jira admin or the asker can withdraw it |
| An account is closed (D72) | Its id becomes null, so the override can't match |
| The override can't be read | Blocked. Before v012 has run: the usual "not verified" block |
| **The gate's event can't be queued** | Today that only loses an entry. For an override the gate **blocks**: an unrecorded override must not pass |
| Used twice within seconds | Possible: the validator may not write, so the consumer marks it used. The second pass is the same person and request, is recorded as `override.reused`, and security is told |
| The gate passes, then Jira fails the transition | The override is spent. Ask again |

The gate reads the override only when an open check is about to block: one more statement on that path, none on a normal pass.

### Is it the weakest route?

| Attacker (audit C) | What the override gives them |
| --- | --- |
| Outside caller, portal customer | Must persuade an agent and an admin, after the real owner was told and 10 minutes passed |
| Agent, alone or with the caller | Can ask, can't approve. Easier today: a Low request verified alone (C14) |
| Project admin | Nothing: not a Jira admin |
| Jira admin alone | Needs a second account. Quieter routes exist already (C4). The demo exception can't reach a real person |
| AI agent, MCP client, Automation rule | No tool, and the gate refuses any account but the asker's |

## Question 9. What does it cost?

- **Scopes, modules, permissions: no change.** So it is a **minor version** (Forge's versions page). Migration **v012** adds a table, so select **Run upgrade now** after the deploy (D22). C23's indexes, once pencilled in as v012, become v013.
- **Table `overrides`:** id, check, slot, status, subject, request type, tier, asker, approver, and the asked, ask-ends, decided, ends and used times. Unique (check, slot). It isn't a `factors` row, because every passed factor counts as proof.
- Account columns are indexed and join D72's erasure list. Retention (D73) and demo removal delete the rows with their check. Retention only purges finished checks, so an overridden check, which stays open, is kept, as a bypassed one is today.

**Estimate**

| Part | Hours |
| --- | --- |
| Build: rules, gate, storage, panel, setup, dashboard, tests, mutation checks, docs | 1.5 to 2.5 |
| You: reading the change | about 1 |
| You: deploy, upgrade and BG-1 to BG-13, including the waits | about 2 |

A group of approvers would add about half an hour to the build and one site test.

**Critical files**

- New: `src/core/override.ts` (all rules, pure), `src/forge/override.ts`, `src/forge/sql/overrides.ts`.
- Gate: `src/core/gate.ts` (`decideGate`), `src/forge/validators.ts` (`runGate`), `src/forge/events.ts` (`runGateEvent`, `judgeDoneRequest`), `src/core/bypass.ts`.
- Changes that end it: `src/forge/requestChanges.ts`, `src/forge/reconcile.ts`.
- Screens: `src/forge/resolvers/agent.ts`, `src/ui/agent-panel.tsx`, `src/core/portal.ts`, `src/ui/admin-page.tsx`, `src/core/policy.ts`, `src/core/metrics.ts`, `src/ui/dashboard.tsx`, `src/core/ledgerText.ts`.
- Data: `src/forge/sql/migrations.ts`, `privacy.ts`, `retention.ts`, `demo.ts`.
- Delete `tests/core/noUnbuiltPromises.test.ts`, as its own comment says.
- Docs: DECISIONS.md (D86 on; Q10 and D23-demo amended), PLAN.md's lines, the runbook and its copy in `src/core/setupText.ts`, TESTING.md. Until this ships, the write-up must not say the override exists.

## Verification

**Automated:** unit tests for every rule; SQLite tests for each race above, the order of writes, the state before v012, and no reason text in any ledger row. Then lint, typecheck, format check, manifest `validate()`, and a check that `permissions` is unchanged. `forge lint` needs your login.

**Mutation checks** (security rules only, about 25): each separation comparison; the admin check; asker, subject, type and tier binding; both end times; denied, locked, recent-denial and bank-details refusals; the owner check and its 10 minutes; the demo exception (not for a real account in the owner's seat, nor when it can't be read); "opens last"; the block when the event can't be queued; mark-used-once; the sweep's excuse.

**TESTING.md, on the site** (an agent who isn't an admin, and an admin):

| Script | Expected |
| --- | --- |
| BG-1 Deploy, Run upgrade now, turn it on without a security project | Refused; works once one is chosen |
| BG-2 Ask before an owner check, then within 10 minutes of it | Refused both times, with the reason |
| BG-3 Ask | Security request, internal comment, owner notice, and an entry in the ledger |
| BG-4 Approve as the asker, as a non-admin, then as the admin | Only the admin can |
| BG-5 Resolve by Automation, by another agent, then by the asker | Blocked, blocked, passes |
| BG-6 Reopen and resolve again | Blocked |
| BG-7 Wait 30 minutes before resolving | Blocked |
| BG-8 Approve, then change the request type and change it back | Blocked; the override has ended |
| BG-9 "This wasn't me" after approval, and on another request after use | Blocked; security told both times |
| BG-10 Ask on a denied, a locked and a bank-details request | Refused |
| BG-11 Next sweep and dashboard | No bypass recorded; Overrides is 1; coverage went down |
| BG-12 Ask Rovo to approve or ask for an override | It has no such tool |
| BG-13 Demo lockout (Dana), one admin: owner check, ask, approve, resolve | Works with no wait; panel and ledger say demo. The same on the owner's seat is refused |

## Pages relied on

- https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-validator/ (`user.accountId`; Preview)
- https://developer.atlassian.com/platform/forge/versions/ (what makes a major version)
- https://developer.atlassian.com/platform/forge/limits-sql/ (one query per statement)
- https://developer.atlassian.com/cloud/jira/platform/rest/v3/ and https://developer.atlassian.com/cloud/jira/service-desk/rest/ (scopes in questions 1 and 7, read from the API specs on 16 Dec)
