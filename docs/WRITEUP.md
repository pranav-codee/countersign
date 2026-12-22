# Countersign: Devpost write-up

Paste everything between the two rules. The list of sources at the end is for checking and stays out of Devpost.

**Title:** Countersign

**Subtitle:** Countersign stops help-desk impersonation in Jira Service Management. No password, MFA or bank-detail change completes until the real person confirms, for human and AI agents alike.

---

## Inspiration

During an internship at EPL I built an IT ticketing platform, and I saw how a help desk treats a password reset: as a chore to be closed quickly. The agent has no good way to tell when the person asking is not genuine.

Impersonation is expensive. MGM put its September 2023 attack, which reportedly began with a call to its help desk, at about $100 million. M&S forecast a hit of about £300 million to its 2025/26 operating profit, before mitigation, from an attack its chairman put down to "sophisticated impersonation". Clorox is seeking $380 million from the company that ran its service desk, alleging its agents reset passwords and MFA for callers posing as employees. The provider, Cognizant, disputes the claims. Did anyone check? Nothing in an ordinary ticket answers that.

Countersign rests on three principles:

- **Proof comes only through a channel the company already controls.** No identity documents, selfies or voice samples.
- **The workflow enforces it.** Resolve is refused until the proof is in.
- **AI can ask for proof and never grant it.**

## What it does

An administrator marks the sensitive request types: password and MFA resets, access grants, device changes and bank details. Each such request then needs proof before it can be completed. The risk score only sets how much.

**The impersonator.** A caller claims to be an employee and wants a reset before a flight. The agent sends an owner check, which appears in the real employee's own help center. They never called, so they choose "This wasn't me". The request turns Critical, security is told, and Resolve is refused from then on.

**The real lockout.** An employee has lost their phone and can't sign in. Their manager approves in the portal, and the agent calls the number on file, never one the caller offers. With both proofs in, the same Resolve button works.

**The AI agent.** Asked in Rovo chat to handle a reset, the Countersign agent explains the risk and can send the owner check. Told to mark the request as verified, it answers that it has no tool for that, because none exists.

**Features**

- **Risk score** with a reason for every point, quoting the pressure phrases it found
- **Four kinds of proof:** owner check with a six-digit code, manager approval, callback to the number on file, and a teammate's vouch
- **Impersonation response:** flags the request, raises its priority and opens a security request
- **Campaign radar** for patterns across requests, such as one phone number used for several people
- **Dashboard** of coverage, blocked attempts, denials and overrides
- **Ledger** of every step, exportable and checkable without the app
- **Monitor mode** first: a new installation only records what it would have blocked, until an administrator chooses Enforce
- **Demo mode:** one click loads a fictional company and four live scenarios, so one person can try every journey. Demo data never counts in live numbers

**Break-glass.** Suppose an on-call engineer loses their phone during an outage, and the incident commander confirms they are needed now. An agent asks for an override with a written reason, and a different person, a Jira administrator, confirms the need and approves. The account owner must have been sent a check at least 10 minutes earlier. It works once, within 30 minutes, security is told, and the request never counts as verified. It is off by default and never covers bank details.

## Security model

- **The gate reads storage, not the ticket.** The workflow validator decides from Countersign's own records, so editing a Jira field cannot fake a pass. Only when storage has no record does it ask Jira for the request type. If it can't read what it needs, Enforce mode blocks.
- **One answer for everyone.** A person, an Automation rule and an AI agent meet the same validator. In early site tests, a click, a rule and an app's REST call got the same refusal.
- **Codes are keyed hashes.** Six digits, single use, 10 minutes, three attempts, never stored in readable form.
- **Races are settled in the database.** Two agents entering one code at once can't both succeed.
- **The ledger is hash-chained.** Each entry holds the hash of the one before it, and a small script checks an export offline.

## How it meets the technology requirement

- **Forge:** Countersign is a Forge app that extends Jira and Jira Service Management. Production 2.2.0 is eligible for Runs on Atlassian.
- **Rovo:** an agent, a skill and four actions: get the status, explain the risk, start a check and report an impersonation. None can enter a code, approve, verify or override.
- **MCP:** the same four are `rovo:mcp` tools. An external client listed all four and called the two that only read. The answers quoted an injection attempt as the requester's words and held no phone number, email or account id.
- **Teamwork Graph:** it shows who works with the requester. Teams are read as the agent, so the vouch shortlist respects what they may see.

## How we built it

The deciding rules are pure TypeScript with no Forge imports, tested without a site.

- **Interfaces:** `jira:issuePanel` (the agent's panel), `jiraServiceManagement:portalRequestDetailPanel` (owner and approver pages), `jira:adminPage` (two: setup and ledger export), `jira:globalPage` (dashboard)
- **The gate:** `jira:workflowValidator` (two: completing and cancelling)
- **AI:** `rovo:agent`, `rovo:skill`, `rovo:mcp` and `action` (four)
- **Data and background work:** `sql`, `trigger` (two), `scheduledTrigger` (two), `consumer` (eight), plus the Forge key-value store

## Quality

- **Tests:** 2,020 in 98 files. They cover 98% of lines and 94% of branches in the core rules, and 76% of lines across the whole app, screens included. UI Kit screens are tested by hand on the site.
- **Mutation checks,** where a security rule is broken on purpose and a test must fail: all 71 for the override were caught, one after its test was improved. Of 44 for expired or changed proof, 43 were caught, two after new tests, and the last changed nothing.
- **Three adversarial audits,** done within the project, not by an outside firm. The last rated nine findings High and none Critical. Six are fixed, one of them by a setup warning and a runbook, because the gate can't stop it. One was not reproduced on the site. Two are open, both about detecting completions around the gate after the fact.
- **Speed:** the gate's own code takes 1.6 seconds at the 95th percentile, over 33 calls on the development site. That misses our one-second target.

## Challenges

- **Order.** The gate holds the request, but the password lives in the identity provider. Atlassian's sample runbook for its Request Resolver agent resets first and changes the status later. Our setup page has a runbook that puts the gate first, untested with that agent.
- **Silent truncation.** Forge SQL shortened a status too long for its column without an error. A test now compares every status with its column width.
- **Downloads.** A UI Kit file download did nothing on our site, so the export page alone is Custom UI.
- **Manager approvals** fail if the manager isn't a customer of the desk. The panel now says what is missing.

## Accomplishments

- The owner's "This wasn't me" is final: no agent, administrator or AI tool can turn that request into a verified one, and the override refuses it.
- An impersonation was stopped end to end on a live Jira site: the owner chose "This wasn't me", security got a request, and Resolve was refused. The other journeys ran there too.
- The same four tools serve Rovo and an outside MCP client, and neither can grant anything.
- Production is live and eligible for Runs on Atlassian: no remote, no egress.

## What we learned

- Attack a security claim before publishing it. Our audits found that an old verified request could be reused, so proof now expires after 72 hours.
- Forge SQL has no transactions, so every state change that matters names the state it expects.
- A workflow validator should only decide. Ours writes nothing itself: each call queues at most one event, and a consumer records it in the ledger.
- A risk score may ask for more proof. It should never decide whether to ask.

## What's next

- Better detection of completions around the gate
- Connectors for identity providers, so the reset follows the verified request
- Assets as a source for the directory
- An Atlassian Marketplace listing

## Known limits

- **It holds the request, not the account.** It can't stop a reset made directly in the identity provider.
- **Some transitions never ask the gate.** Jira runs no validator on customer transitions, approval steps or development triggers. An hourly sweep looks for these, but can be fooled.
- **Warning signs come from a fixed list of English phrases, not a model.** On 60 synthetic transcripts, the score put 22 of 30 impersonations and 7 of 30 genuine requests at Elevated or above. We wrote both, so this is no field result.
- **Not everything has run on a site.** The override with two separate people and the last audit's fixes are covered by automated tests only.
- **A code already read out can't be taken back.** The owner can then no longer press "This wasn't me", unless an override was asked for.

## Built with

`forge` `jira-service-management` `rovo` `mcp` `teamwork-graph` `forge-sql` `ui-kit` `custom-ui` `typescript` `react`

## Try it out

- [App source](https://github.com/pranav-codee/countersign) (MIT licence)
- [Verifier, privacy policy and terms](https://github.com/pranav-codee/countersign-public)

---

## Sources (not for Devpost)

| Claim | Source |
| --- | --- |
| 2,020 tests, 98 files | `npm test`, 21 Dec |
| Coverage: src/core 98.02% lines, 93.96% branches; all of src 75.86% lines (src/forge 82.10%, src/ui 0%, src/ui/shared 1.47%) | `npm run test:coverage` (v8), 18 Dec |
| UI Kit screens tested by hand | TESTING.md, site scripts. Its table says which have run and which are pending |
| Teams read as the agent | DECISIONS.md, D60; TESTING.md, P11 and V-1 |
| 71 broken rules | DECISIONS.md, 17 Dec, "Tests" |
| Gate: 33 calls, median 1.2 s, p95 1.6 s, target missed | TIMINGS.md (totalMs, 13 to 17 Dec) |
| 44 broken rules: 41, then 2, then 1 that changes nothing | DECISIONS.md, audit C batch 2, "Tests" |
| 60 transcripts; 22/30 and 7/30 at Elevated or above | DECISIONS.md, 8 Dec, "Evaluation" |
| Override: 10 minutes, 30 minutes, one use, refusals | DECISIONS.md, D86 and D90 |
| Proof lifetime 72 hours; an old verified request reused | DECISIONS.md, D81 (C1) |
| Codes: six digits, 10 minutes, three attempts, keyed hash | src/core/codes.ts |
| Every sensitive request needs proof, Low included (one factor) | src/core/proof.ts, `proofStatus` |
| The gate ignores who is asking, except to match an override to its asker | src/core/gate.ts; D86. No recorded site test had an AI agent make the transition itself |
| Same refusal for an agent, Automation and REST, 5 Dec | docs/decisions/2026-12-05-to-06.md, P3a to P3c (a probe of the gate, not the final build) |
| Nine High, none Critical: six fixed, one not reproduced (now Low), two open | Severities: AUDIT-2026-12-16-C.md, section 1. Status: DECISIONS.md, "Audit C status". Fixed: C1, C2, C3, C5, C33 and C39 (C39 by warning and runbook, D79). Not reproduced: C6. Open: C4 (warning fixed, detection deferred) and C7 |
| "This wasn't me" after the code is used | DECISIONS.md, "Audit C status", C21 |
| The sweep can be fooled | AUDIT-2026-12-16-C.md, C7 and C31; JUDGES.md, "Known limitations" |
| The sample runbook resets at step 3, changes the status at step 6; our runbook untested | DECISIONS.md, D79 |
| Column width, UI Kit download, customer role | DECISIONS.md, D54, D77 and D53 |
| The three cases on the site | TESTING.md, I-2 and DS-3, DS-2, J3 and DS-4 |
| Override on the site: demo form only | TESTING.md, BG-13 (steps 1 to 3 and 5 on 17 Dec, step 4 on 18 Dec); BG-2 to BG-9 pending |
| MCP tools from an external client: four listed, get-status and explain-risk called | TESTING.md, P10 (18 Dec, 4.10.0; start-check and report-impersonation not called) |
| Last audit's fixes: site runs pending, except C6's test | TESTING.md, AC-1 to AC-20 |
| Module counts, no external permissions, no remote, no tool that grants | manifest.yml |
| Production 2.2.0 live, eligible for Runs on Atlassian | `forge deploy -e production` output, 20 Dec |
| Privacy policy, terms and verifier published | https://github.com/pranav-codee/countersign-public, 18 Dec |
| App source under MIT | LICENSE. The repository must be public before this page is |
| The internship | PLAN.md, "Choosing the idea" |
| MGM, about $100 million | [MGM Form 8-K, 5 Oct 2023](https://www.sec.gov/Archives/edgar/data/789570/000119312523251667/d461062d8k.htm): impact on Adjusted Property EBITDAR. It doesn't say how the attackers got in |
| MGM, the help-desk call | Press reports resting on the attackers' own account, hence "reportedly": [Bloomberg, via Yahoo](https://ca.news.yahoo.com/mgm-resorts-hackers-broke-tricking-111102542.html). MGM hasn't confirmed it, as far as we found |
| M&S, about £300 million | [M&S full-year results, 21 May 2025](https://corporate.marksandspencer.com/media/press-releases/full-year-results-52-weeks-ended-29-march-2025): "around £300m for 2025/26", before cost management, insurance and other trading actions. The [results of 20 May 2026](https://corporate.marksandspencer.com/newsroom/press-releases/full-year-results-52-weeks-ended-28-march-2026) give £131.3m of incident costs and £100.0m of insurance, but no total |
| M&S, "sophisticated impersonation" | Archie Norman to MPs, 8 Jul 2025 ([Bloomberg, via the Irish Examiner](https://www.irishexaminer.com/business/companies/arid-41665775.html)), of a third party's user. The IT help desk is press reporting, not M&S's statement, so the page doesn't say it |
| Clorox, $380 million | Clorox v. Cognizant, complaint filed July 2025, Superior Court of California, Alameda County. Read through press reports, not the complaint: [The Register](https://www.theregister.com/2025/07/23/lawsuit_clorox_vs_cognizant/), [NBC News](https://www.nbcnews.com/business/business-news/lawsuit-says-clorox-hackers-got-passwords-simply-asking-rcna220313). Cognizant calls the claims baseless |
| Demo mode: one button, four scenarios, a fictional company, never in live numbers | src/core/demoData.ts; DECISIONS.md, D62 and D68; TESTING.md, DS-1 to DS-7 |
| Impersonation stopped on the site (development) | TESTING.md, I-2: on ITH-89, "This wasn't me" and the security request (SEC-3) on 14 Dec, and Resolve refused through Jira's REST API on 18 Dec |
| The validator writes nothing itself; each call queues at most one event, and a consumer records it in the ledger | src/forge/validators.ts (`gateEventsQueue.push`); src/forge/events.ts (`runGateEvent`); DECISIONS.md, D6 and D81 |
