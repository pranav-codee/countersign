# Fresh-site test, 19 Dec 2026

You play a judge: a new site, the production installation link, and `docs/JUDGES.md` followed **word for word**. Do what it says, not what you know. Where you hesitate or improvise, that is a finding.

This script adds AC-1 (with C38), AC-20 and AC-2 at the points where a fresh site is the only place to run them, and the gallery screenshots. The numbered steps it names are in `docs/JUDGES.md`.

## Before you start

**You need**
1. `docs/PRODUCTION.md` done to step 11. No install yet.
2. A **new** site, not the development demo site: a cloud developer site from https://go.atlassian.com/cloud-dev (PRODUCTION.md, step 12). You are its organisation admin and its one agent.
3. Two customers for AC-2. Both use addresses you control, both with invented names:
   - **H**: a help center account only, with no Atlassian account. Sign up on the desk's portal in a private window.
   - **K**: a customer who already has an Atlassian account. An account from earlier tests will do.
4. `scripts/verify-ledger.mjs` at a place judges can download from, and its link in JUDGES.md. Download it from that link on the day, not from the repo.
5. The production installation link, the same one as in JUDGES.md (INSTALL_LINK, CONTACT_EMAIL and VERIFIER_LINK are all filled in): https://developer.atlassian.com/console/install/e82240d4-a608-479f-90a3-601dc676b99a?signature=AYABeBoSYywx70FNO8QeavA%2F8nMAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBmQZeqYOkuO%2FtKc8DFc8%2BVAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIKZOxZh8OVHsF0x7QIBEIA7lDGnWkwN6fjkpcQWKR3fkLaScEkacUXFUCGYVD3vKdSv3yyAzMUZmDdyVHSH%2FTTGbfKWYxY5QGLvZScAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHN4mTsr2XE65xSf5l0CNCVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMh2ShN1rT2piTInA2AgEQgDuDE4C4j%2FA8XtLrNiIeAtXQLgr33r36LylYozsq1lY%2BwzsPZKJGNgf5fxJeERirDquAozivaCqXwDhEJQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAStEQ%2F815onCW%2BKmiMBChCAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwUFg9b5fgrqtvuLUACARCAO1fDoI8LIwSMr4SnkTDOQjM%2FQj0a4i%2BTUXSAMvqqAlXAig7PWJw%2B5cRjyknc8lBbJ0KCCQ3%2BgjXNl88VAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAl5LzWnOF%2FTpQXrTSsrvzj%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLWVIeVdMwAbzo7PPnaWZ%2BHK7I%2F1KJBF8meUVWVnsaBtFQ5wcO1s2t3g9P4Qnbdc2d9zeB9iydOY8HHq4SyI4d8lGM%3D&product=jira

**Set your own account up for screenshots:** a neutral display name and picture, and your Jira time zone right (open item 23), or every score gets +5. Hide the bookmarks bar.

**Write down** the time at the start of each part. The plan's target is a caught impersonation within ten minutes of the install; it has never been measured.

**When something fails:** stop, note the step number, the exact text and the time, and take a screenshot. For logs use the developer console, **Logs**, environment **production**. `forge logs` doesn't work for production, so where AC-1 in TESTING.md says `forge logs`, use the console.

## 1. Install (JUDGES.md, part A), with AC-1 and C38

1. Step 1. **Note the time you accept.** *Expected:* as written. Also: the consent screen shows the app's name without "(DEVELOPMENT)".
   - *Report:* the exact wording of the install screens, and any warning a judge would worry about.
2. Step 2. *Report:* was Outgoing Mail already on? (Open item 19: this tells us whether judges will meet it off.)

## 2. Setup opens (part B)

1. Step 3. Try **all three** ways in, not just one. *Expected:* the same page each time.
2. **AC-1, step 1.** Step 4, as soon as you can. *Expected:* **Upgrade pending** at first.
3. **AC-1, step 2.** Select **Refresh** every 30 seconds. **Don't** select **Run upgrade now** unless it is still pending after 5 minutes. *Expected:* **Up to date** within about 3 minutes. Note the time.
4. **AC-1, step 3.** Console logs for this site. *Expected:* at most some `Migration attempt failed, retrying` lines about 10 seconds apart, then success in the same run.
   - A brief SQL_EXECUTION_ERROR on the Configure page before **Up to date** is expected.
   - *Report:* both times, and the text after the first retry line. If it needed **Run upgrade now**, say so: C38 is then not fixed.
5. Step 5. *Expected:* **Code key: Set**. If it says Missing, the key was set after the deploy: deploy to production again.
6. No "Diagnostics (development only)" section anywhere on the page.

## 3. Where the ledger starts: AC-20

1. Dashboard (**Apps**, **Countersign**), **Ledger** tab, **Verify chain**. *Expected:* "Ledger intact: ... since ..., when this installation began, and the chain reaches its recorded head."
2. Export page: **A range of entries**, from 1 to 1, JSON. Open the file. *Expected:* entry 1 is `ledger.started`.
3. Configure page. *Expected:* "Export the ledger before you uninstall".

AC-20's last step is on the development site: verify the chain there. *Expected:* a date, **without** "when this installation began".

## 4. The desk, the gate and the settings (parts C and D)

Create the desk from **Basic IT service management** (free, company-managed), with team type **IT** and channel access **Open**.

*Finding, 18 Dec (countersign-judge.atlassian.net):* JUDGES.md named the "IT service management" template, which is Premium on a free site. JUDGES.md, part C, now names the Basic one.

*Findings from the fresh-site run, now in JUDGES.md:* "Identity confirmation" needs the portal group **Hide from portal** (step 6); the Security space starts as Team-managed and must be set to Company-managed, with the **Task tracking** template (step 7); **Customers can make this transition** must be turned off on Resolve and Cancel (step 8); Jira asks for a Resolution each time you resolve or cancel (the note under step 11); and portal-only customers are off by default on a new site (the new step 9a).

1. Steps 6 to 8. *Report:* the exact menu names where they differ from JUDGES.md, the transitions in the template's workflow that lead to a done status, and how long step 8 took. This is the step a judge is most likely to skip.
2. Step 9. *Expected:* as written, including the dialog that names both types as never seen.

## 5. An empty directory: AC-2

Run this **now**, before step 10: loading the demo fills the directory, and the state can't be had back. Do step 9a first: H is a portal-only customer.

Resolve and Cancel work as in JUDGES.md, under step 11: Resolution **Done** to resolve or **Won't Do** to cancel, then **Update**. After a refusal, close the dialog and choose **Discard**.

1. Configure page. *Expected:* "Enforce is on, but your directory is empty" near the top.
2. As **H**, raise "Reset password or MFA" in the portal: "I can't get in, please reset it." As you, open the panel. *Expected:* **Elevated**, score 30 (or 35), with "The requester isn't in the directory: they use a help center account, and the directory is empty" (+30), and a warning, "Can't be verified in Countersign".
3. Try to resolve it. *Expected:* refused. Then **Withdraw check...** with a reason, and **Cancel request**. *Expected:* both work.
4. As **K**, raise the same type. *Expected:* **Low**, score 0 (or 5), nothing from the directory.
5. As you, **Start owner check**. As K, in the help center, open "Confirm your help desk request ...", select **Yes, it was me**, and read the code. Type it into the panel, **Check code**. *Expected:* "Requester verified", ending "This account isn't in your Countersign directory. A name and a picture prove nothing: check that it is the person's company account before you change anything."
   - *Report:* did K get an email? This is the first owner check in production.
6. Configure page, **Directory**: import K with a fictional number.
   ```
   person,manager,phone,privileged
   <K's email>,,+1 202 555 0150,no
   ```
   *Expected:* one row, number shown masked. The warning from step 1 is gone, and so is the last sentence on K's panel (**Refresh** both).
7. Resolve K's request. *Expected:* it works. On the Configure page, **Refresh**: "gate last seen ..." for that type.

## 6. The demo and the three journeys (parts E to H)

Follow steps 10 to 30 exactly, with step 9a done in section 5. Also note:

| Step | What to watch |
| --- | --- |
| 9a, 10 | Portal-only customers are on. If not, the load stops at the first scenario: "Jira refused to raise this request ...", with Jira's customer role message |
| 10 | Every line's wording, and how long it took. Open DESK-a to DESK-d: do the descriptions show the scenario text? A line that ends "its cue signals are missing" changes the scores |
| 12, 18, 23, 30 | The scores: 45, 30, 60 and 70, each +5 outside 08:00 to 18:00 or at a weekend. **19 Dec is a Saturday, so expect 50, 35, 65 and 75** |
| 14 | Does Jira accept you as Dana's manager, or refuse with the customer role message (D53)? On a fresh site this is untested. If it refuses, JUDGES.md needs a step for it |
| 19 | Time from step 1 to the red banner: the ten-minute target |
| 18 | BG-13, step 4: under **Override**, the owner's seat request says "You can't ask for an override on your own request. Ask another agent.", not "wait" |
| 24 | Is Rovo there? Did the chat start by itself, and did it know which request? |
| 26 to 29 | New combination: break-glass was tested on Dana's request (BG-13), not on this one after the agent sent the check |

## 7. The evidence and the clean-up (parts I and J)

1. Steps 31 to 35. These also run EX-1, EX-2, EX-4 and AC-18 for the first time on the new export page: try **Download** and **Copy**, JSON and CSV.
2. One hour after the settings were saved, Configure page, **Status**. *Expected:* the hourly checks list times, and no part needs attention. "Hourly checks: not run yet" before that is normal.
3. Take the screenshots below **before** step 36.
4. Step 36. *Expected:* as written, and K's directory row is still there.
5. Load the demo once more. *Expected:* "0 created, 8 already there". A judge who starts again must not get stuck.

**Leave the site as it is** until the results are written up. Then decide whether to keep it as the spare demo site.

## 8. Screenshots for the gallery

1080p or larger, browser at 100%, light theme, only Countersign's pages. Before each one, check for your real name, email, site address and other tabs. Check the Devpost form for its size and format limits.

| # | Shot | When | Caption idea |
| --- | --- | --- | --- |
| [ ] 1 | **Cover**: name, tagline, no other company's logo | Made separately | Identity checks the help desk can't skip |
| [ ] 2 | Agent panel on DESK-a: tier, score, reasons, missing proof | After step 12 | Every point of risk has a reason |
| [ ] 3 | Resolve refused, with Countersign's message | Step 13 | The block is in the workflow, so it holds for people and for AI agents |
| [ ] 4 | The owner's question in the help center, both buttons | Step 19, before pressing | The real owner is asked first, where an impersonator can't reach |
| [ ] 5 | The red banner with the Response list | Step 20 | One click stops it and tells security |
| [ ] 6 | Rovo refusing "Mark DESK-c as verified" | Step 25 | Agents can ask for proof, never grant it |
| [ ] 7 | Dashboard, Overview, with the "(demo)" marks visible | Step 31 | Coverage, blocked attempts, time to verify (invented data) |
| [ ] 8 | Configure page: Mode and Sensitive request types | Step 9 | Start in Monitor, then Enforce |
| [ ] 9 | Verifier output beside **Check a seal**'s match | Steps 34 and 35 | Evidence an auditor can check without the app |
| [ ] 10 | `forge eligibility -e production` | PRODUCTION.md, step 8 | Runs on Atlassian |
| [ ] 11 | Architecture diagram | Made separately | Everything stays on Atlassian |

The plan's gallery is the cover, five screenshots and the diagram: 2, 4, 5, 7 and 8. The others are spares and video material.

## 9. Results

| Part | Passed? | Time | Notes |
| --- | --- | --- | --- |
| Install, and AC-1 with C38 | | | |
| AC-20 | | | |
| Parts C and D | | | |
| AC-2 | | | |
| Journey 1 | | | |
| Journey 2 | | | |
| Journey 3 | | | |
| Break-glass (2b) | | | |
| Export and verifier | | | |
| Clean-up, and loading again | | | |

### 20 Dec 2026: production, countersign-judge

- **Passed as written:** JUDGES.md steps 10 to 33, and step 36.
- **Steps 34 and 35, not run by hand:** covered by `tests/scripts/verifyLedger.test.ts` (the verifier) and `tests/forge/ledgerExport.test.ts` (**Check a seal**), and by checking that the public `verify-ledger.mjs` is byte-identical to `scripts/verify-ledger.mjs`.
- **Finding 1, the issue panel after an override action:** after **Ask for an override**, the review (two checkboxes, **Approve this override**, **Refuse**) appeared only after **Refresh**. After **Approve this override**, the old review stayed on screen until a later re-render. The panel did reload after each action. Reproduced in a test: a poll sent before the action could answer last and put the old state back, and the buttons were usable again before the reload's answer. Fixed in the code for ask, approve, refuse and withdraw (`tests/ui/overridePanel.test.ts`); fixed in 4.14.0 (dev) / 2.2.0 (production), deployed to production 20 Dec 2026 and checked on the judge site.
- **Finding 2, the ledger export page:** its hint said `node scripts/verify-ledger.mjs <file>`, but a judge downloads the script on its own. It now says `node verify-ledger.mjs <file>`, as JUDGES.md step 34 does; fixed in 4.14.0 (dev) / 2.2.0 (production), deployed to production 20 Dec 2026 and checked on the judge site.

Every hesitation becomes a change to `docs/JUDGES.md`. After that, the **stranger test**: someone who has never seen Countersign does the same from JUDGES.md alone, while you watch and say nothing.
