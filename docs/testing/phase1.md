# Countersign manual test scripts: probes P1 to P4 and Phase 1 to 1.1.2

Moved unchanged from TESTING.md on 8 Dec: the platform probes, Phase 1 setup, scripts A to O, the 1.1 results, and the 1.1.1 and 1.1.2 re-tests (R0 to R7). The shared conventions and the script index stay in TESTING.md.

## Platform probes P1 to P4 (done, 5 Dec 2026; kept as a record)

All four probes passed. The results are in `docs/DECISIONS.md` (D1 to D5, and P4). The probe code, the `probe_log` table and the filtered probe panel were removed in Phase 1, so the steps below no longer run. They are kept as a record of what was tested.


These steps run the three platform probes on the development install at
`https://one-atlas-ghou.atlassian.net`, in the JSM project **IT Help Desk (ITH)**.
Every probe result is written to `forge logs` and to the `probe_log` table, and the agent panel
shows the last ten rows. Nothing in these steps needs a secret.

You need two browser sessions: your normal one (admin and agent) and a private window signed in
as **Olivia Owner** (customer).

Note the local time when you start each probe; it helps match your report to the logs.

---

### Setup

**S1. Create the hidden request type.**

1. Go to ITH, **Project settings > Request types**, then **Create request type**.
2. Name it exactly `Identity confirmation`. Use the issue type that ITH's service requests use, for example `[System] Service request`.
3. Do not add it to any portal group. It must show as hidden from the portal.

*Expected:* the request type exists and is not visible on the ITH help center.

**S2. Add the validator to the "resolve" transition.**

1. In **Project settings > Workflows**, edit the workflow used by the `Identity confirmation` issue type. Also edit the workflow used by `Get IT help`, if it is a different one.
2. Select the transition that completes a request, the one into **Resolved**, **Done** or **Completed**.
3. Choose **Add rule**. In the new editor this is under **Validate details**. Pick **Countersign verified gate** and save.
4. Publish or update the workflow.

*Expected:* the transition lists "Countersign verified gate" as a validator.
*Report:* the transition's name.

**S3. Open the probe panel.**

1. As yourself, open any ITH request in the agent view.
2. Open the app panel: select the **Countersign** button in the work item's toolbar (or the **Apps** menu), then **Countersign**.
3. If the panel asks you to **Allow access**, allow it. That consent is what lets the app act as you (asUser).

*Expected:* a panel titled *Countersign platform probes* with four sections: P3 verified flag, P2 raise a request, P3c transition as the app, and probe_log. The P2 list shows request types as `Name (id N)`. The new type shows as `Identity confirmation (id N), hidden from portal`.

*Report:* the id **N** of `Identity confirmation`, and anything the probe_log table shows. An empty table saying "No probe results yet." is fine. A red error means the database migration hasn't run yet.

**S4. Wait for me.** I put **N** into the filtered portal panel's display condition (`manifest.yml`, module `probe-owner-check-filtered`) and redeploy. Run P2 while you wait. Start P1 only after I confirm the redeploy.

---

### P2: raising a request on the owner's behalf

Run each step from the agent panel on any ITH request. After each one, the probe_log table gains a `P2` row.

**P2.1.** Choose `Identity confirmation (… hidden from portal)` and select **Raise as me (asUser)**.

- *Expected (this is the question):* either a green message `created ITH-x`, or an amber message with an HTTP status and Jira's error.
- The message also shows `canRaiseOnBehalfOf=true|false|unknown`.

**P2.2.** Same request type, **Raise as app (asApp)**.

**P2.3.** Choose a visible type (for example `Get IT help`) and select **Raise as me (asUser)**.

**P2.4.** Same visible type, **Raise as app (asApp)**.

**P2.5.** Open each request the steps created.

- *Expected:* **Reporter** is Olivia Owner. Note who the work item says created it: you, or the app.

*Report for P2:* the exact message of each step, and for every created key, who shows as reporter and as creator.

---

### P1: the portal panel (after I confirm the S4 redeploy)

If a panel doesn't look up to date after my redeploy, reload the page without the cache (Ctrl+Shift+R) and try again.

**P1.1.** In the private window, as **Olivia Owner**:

1. Go to `https://one-atlas-ghou.atlassian.net/servicedesk/customer/portals` and open **Requests**.
2. Open the `Identity confirmation` request from P2.1 or P2.2.

*Expected:* at the bottom of the request's side panel, two app panels appear. They are titled **Countersign check** and **Countersign check (filtered probe)**. Each shows `Matches reporter: yes`, `Viewer known to the server: yes`, an account type, and `Request type: Identity confirmation`.

*Report:* whether the request was visible to Olivia at all, which panels appeared, and their exact contents. A screenshot helps.

**P1.2.** As Olivia, open the visible-type request from P2.3 or P2.4.

*Expected (this is the question):*
- The **filtered** panel should not appear at all, if the display condition works.
- The **unfiltered** panel renders nothing. Report whether its title **Countersign check** still appears, as an empty frame or a header with no content, or whether nothing is drawn at all.

**P1.3.** In your normal window (you, the agent and admin), open the same `Identity confirmation` request in the **portal**, not the agent view.

*Expected:* `Matches reporter: no`, with your account type.

*Report for P1:* the steps above, plus the time you ran them.

---

### P3: the workflow validator

Use one of the `Identity confirmation` requests created in P2. Its workflow carries the validator. Call it **ITH-G**. Keep the agent panel open on ITH-G.

**P3a. A click in the agent view.**

1. In the panel, select **Clear flag**.
   - *Expected:* the lozenge shows **Not verified**.
2. Use the status button to move ITH-G through the gated transition.
   - *Expected:* the transition is refused with: "Countersign: the requester's identity has not been verified for ITH-G. Verify the requester in the Countersign panel before completing this request."
   - *Report:* the exact text and where it appeared (a flag, a dialog, or inline).
3. Select **Set flag**. The lozenge shows **Verified**. Run the transition again.
   - *Expected:* it succeeds.
4. Move ITH-G back to an open status if the workflow allows it. Otherwise use another `Identity confirmation` request for P3b and P3c.

**P3b. A Jira Automation rule.** Create the rule once:

1. In ITH, go to **Project settings > Automation** and select **Create rule**.
2. **Trigger:** *Manual trigger from work item*. Leave it open to anyone and save.
3. **Action:** *Transition work item*. Set the destination status to the gated status (Resolved, Done or Completed, as in S2). Save.
4. Name the rule `PROBE P3b resolve`. Leave the actor as the default (**Automation for Jira**). Turn the rule on.

Then:

5. On ITH-G, select **Clear flag** in the panel.
6. Open the work item's **Automation** menu (the lightning icon, or **Actions > Automation**) and run **PROBE P3b resolve**.
   - *Expected:* the request does not move.
7. Open **Project settings > Automation > Audit log**, then the latest run of `PROBE P3b resolve`.
   - *Expected:* status *Some errors* or *Failure*, with an error naming the transition and containing the Countersign message.
   - *Report:* the exact audit log text.
8. Select **Set flag**, run the rule again, and check the audit log.
   - *Expected:* *Success*, and the request moves.

**P3c. The app calling the transition API as the app.**

1. Move ITH-G back to an open status, or use a fresh `Identity confirmation` request.
2. Select **Clear flag**.
3. In **P3c: transition as the app**, choose the gated transition and select **Transition as app**.
   - *Expected:* an amber message with an error status (most likely `HTTP 400: …`) containing the Countersign message, and the request does not move.
   - If the transition isn't in the list, the app account can't see it. Report that.
4. Select **Set flag** and repeat.
   - *Expected:* a green `HTTP 204`, and the request moves.

*Report for P3:* each step's outcome and exact message, with the time. The probe_log table also shows a `P3 validator allowed/blocked` row for every validator call, with its run time in `ms`. Tell me if a transition was blocked but no `P3 validator` row appeared.

---

### P4: the portal panel's display condition (Phase 1, step 0)

Deployed as version 2.3.0. The **Countersign check** portal panel now has a display condition, so it should appear only on requests that carry the app's `countersign-confirmation` issue property. The filtered probe panel (request type 329) is unchanged, so ignore it here. Reload every page with Ctrl+Shift+R.

**P4.1. Before marking.** As **Olivia Owner** in the private window, open **ITH-3** in the portal.

- *Expected:* no **Countersign check** panel, and no empty title either. **Countersign check (filtered probe)** still appears.

**P4.2. Mark it.** As yourself, open **ITH-3** in the agent view. In the Countersign panel, under **P4**, select **Mark as confirmation request**.

- *Expected:* a green `Marked ITH-3: HTTP 200` (or 201).

**P4.3. After marking.** As Olivia, reload ITH-3 in the portal.

- *Expected:* the **Countersign check** panel appears, showing `Matches reporter: yes`.

**P4.4. Another request.** As Olivia, open **ITH-6**.

- *Expected:* no **Countersign check** panel and no title.

**P4.5. You in the portal.** In your normal window, open the marked ITH-3 in the **portal** (not the agent view).

- *Expected:* the panel appears with `Matches reporter: no`.

**P4.6. Unmark.** In the agent view of ITH-3, select **Unmark**, then reload ITH-3 as Olivia.

- *Expected:* the panel disappears again.

**P4.7. Request facts.** In the agent view, select **Read request facts** on these three requests:

- **ITH-1**
- **ITH-3** (raised by the app)
- a request **Olivia raises herself in the portal** right now, on any visible type (for example Get IT help)

- *Expected:* a green line for each request. It reads `channelProperty=HTTP …; channel=…; requestTypeField=…; search=HTTP 200; searchTypeId=…; searchChannel=…; user=HTTP …; timeZonePresent=yes|no`. No names, emails or account ids appear.

*Report for P4:* the outcome of each step, including whether a title appeared without content, the three request-facts lines, and the time you ran them.

---

### After the probes

- Done in Phase 1: the probe code, the `probe-owner-check-filtered` module and the `probe_log` table are gone.
- Please delete the Automation rule **PROBE P3b resolve** (ITH, **Project settings > Automation**). Nothing uses it any more.
- The test requests ITH-1 to ITH-7 can stay. They were created before any type was mapped.

---

## Phase 1: the core loop

Updated for **Phase 1.1** (the hardening release). Run these against the version `forge deploy` reports for 1.1, on `https://one-atlas-ghou.atlassian.net`, project **IT Help Desk (ITH)**.

### Phase 1.1 site results (2.7.0, Enforce mode, 6 Dec 2026)

| Result | Scripts |
| --- | --- |
| Passed | A, C, D, E2, H, I, J, K, N, O |
| Skipped | E: the owner response window can't be set below a code's 10-minute life on the site; unit tests cover it |
| Not in the report | B, F1, M (F2 has no run of its own) |

Your report also listed "G"; there is no script G, and you confirmed it was a mislabel.

### Phase 1.1.1 and 1.1.2 re-test results (2.9.0, Enforce mode, 7 Dec 2026)

| Result | Scripts |
| --- | --- |
| Passed | R2, R3, R4, R6, R7, B, F1 |
| Not seen on the site | R5 (Assess now): the trigger was always faster than you, so the assessing state never showed. An unmapped request shows no **Assess now** button, as designed: its panel reads "not sensitive". So **Assess now** itself hasn't run on the site; unit tests cover it |
| Also confirmed | A blocked Resolve after a withdraw is logged with reason `check_withdrawn`. A denial closes its confirmation request within about 4 seconds |
| Found, fixed in 1.1.3 | The six panel and wording problems in "Phase 1.1.3 re-test" below |

**Bugs found, fixed in 1.1.1 (not yet deployed):** the re-test steps are in "Phase 1.1.1 re-test" below.
1. Proof on a denied, locked or withdrawn check still listed missing factors.
2. One Reporter change on a confirmation request (ITH-23, parent ITH-22) wrote "Confirmation request pointed at someone else" three times (#62, #64, #67).
3. "a Elevated-tier request".
4. A confirmation request's panel said "No ledger entries for this request yet."

**Setup notes from your run:**
- The portal tile for "Reset password or MFA" is under **Logins and Accounts**.
- Cancel request (901) has customer transitions off, so Olivia no longer sees **Cancel**.
- The owner response window was set to 1 for E2 and is back to 30.

### Setup

**P1-S0. Before anything else (Phase 1.1).**

1. **You:** delete the Automation rule **PROBE P3b resolve** in ITH (**Project settings > Automation**). It was a probe; left in place it would resolve requests by itself and confuse every script below.
   - *Expected:* the rule is gone from the list.
2. Open the Countersign admin page (see P1-S4, step 1). Under **Status**, **Database** shows **Upgrade pending**, because 1.1 adds two columns (migration v003_1) and a minor version doesn't run migrations by itself (D22). Select **Run upgrade now**, wait one minute, then select **Refresh**.
   - *Expected:* **Up to date**. Until then the agent panel shows an error box on requests that have a check. That is expected and goes away once the upgrade has run.
   - If it stays pending after three minutes, report it. I'll read the logs.

**P1-S1. Set the code key (you, in your own terminal).** Countersign never generates, sees or logs this value.

1. In the app folder, run this in a terminal:

   ```
   node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | forge variables set --encrypt --read-secret-value -e development COUNTERSIGN_CODE_KEY
   ```

   This creates a random 32-byte value and pipes it straight into Forge. It is never shown on screen and never written to your shell history.
2. Tell me when it's done, and I'll redeploy. A redeploy is needed before the variable takes effect. You can also run `forge deploy -e development --non-interactive` yourself.

- *Expected:* the CLI confirms the variable was set. `forge variables list -e development` shows `COUNTERSIGN_CODE_KEY` as encrypted, without its value.

**P1-S2. Create the sensitive request type.**

1. In ITH, go to **Project settings > Request types** and select **Create request type**.
2. Name it `Reset password or MFA`. Use the same issue type as "Get IT help", for example `[System] Service request`.
3. Add it to a portal group, so customers can see it. (On your site it is under **Logins and Accounts**.)

- *Expected:* Olivia sees "Reset password or MFA" in the ITH help center.

**P1-S3. Workflows.**

1. In **Project settings > Workflows**, open the workflow used by `Reset password or MFA`. It is probably the same one as "Get IT help".
2. Check that **Resolve this issue** (761) still has the **Countersign verified gate** validator from the probes. If it doesn't, add it.
3. Select **Cancel request** (901). Choose **Add rule**, then **Validate details**, and pick **Countersign finished gate**.
   - On your site, Cancel request (901) has customer transitions turned off, so customers don't see **Cancel**. Leave it that way.
4. Update or publish the workflow.

- *Expected:* Resolve lists "Countersign verified gate" and Cancel request lists "Countersign finished gate".
- *Report:* the names of both transitions, and whether Close (941) has no Countersign rule.

**P1-S4. The admin page.**

1. Go to **Settings (gear) > Apps**. In the left menu, under the apps section, select **Countersign**. If it asks you to **Allow access**, allow it.
   - *Expected:* a page with **Status**, **Mode**, **Confirmation request type**, **Working hours** and **Sensitive request types**.
   - Loading shows a spinner. A red box with **Try again** is the error state.
2. Under **Status**, **Database** shows **Up to date** (P1-S0).
3. **Code key** shows **Set**. If it shows **Missing**, P1-S1 or my redeploy hasn't happened yet.
4. **Mode** shows **Monitor** selected. Leave it.
5. **Confirmation request type:** choose `ITH: Identity confirmation`. Only request types hidden from the portal are offered.
6. **Fallback time zone:** leave it at `UTC`.
   - **Owner response window:** leave it at `30` minutes.
7. **Sensitive request types:** in the ITH table, set `Reset password or MFA` to **Authentication reset (password, MFA, recovery codes)**. Leave every other type as **Not sensitive**.
   - The `Identity confirmation` row shows a **Confirmation type** lozenge, and its select is disabled.
8. Select **Save**.
   - *Expected:* a green "Saved (version 1). Open requests are being re-classified in the background."
9. Select **Verify chain** (from Phase 3: Countersign dashboard, Ledger tab; it was **Verify ledger** on the admin page).
   - *Expected:* green "Ledger intact: N entries verified, and the chain reaches its recorded head." N is small: one `policy.changed` entry plus the backfill entries.

- *Report:* each step's outcome, and the exact text of any error.

---

### F1. Monitor mode: nothing is blocked, and would-be blocks are logged

1. As Olivia, raise a **Reset password or MFA** request in the help center. Call it **R1**.
2. As you, open R1 in the agent view and open the **Countersign** panel.
   - *Expected, at first:* "Countersign is assessing this request..." with a spinner. Within about 10 seconds it refreshes by itself.
   - *Expected, then:*
     - A grey **Monitor mode** lozenge.
     - **Risk:** a green **Low** lozenge, "Score 0 of 100" (or 5).
     - The **reasons** table includes:
       - "Raised by the requester themselves" (0)
       - "Arrived through the help center" (0)
       - "Created during working hours in the requester's time zone" (0), or "Created outside working hours ..." (+5)
     - Seven grey rows end in "not yet available": affected user, callback reused, privileged target, campaign, callback not on file, owner active, social-engineering cues.
     - **Proof:** "Required for Low: One factor." and "Not verified: ... still missing one factor, such as an owner check".
     - **Factors:** "No factors yet."
     - **Ledger:** "Classified as sensitive", then "Check created: score 0, tier low ...", each with "#seq hash".
3. Resolve R1 without verifying.
   - *Expected:* it resolves (monitor mode). Reload the panel. The ledger has a new row: "Would have blocked (monitor mode): gate verified, reason check_open, transition ...", with you in the **By** column.

- *Report:* the score and every reason line, how long "assessing" lasted, and the ledger rows.

### Switch to enforce

On the admin page, set **Mode** to **Enforce** and select **Save**.

- *Expected:* "Saved (version 2)." There is no warning dialog, because no new types were mapped.
- The agent panel lozenge now shows **Enforce mode**.

### A. Happy path (enforce): Olivia, Low tier, one owner check

1. As Olivia, raise a **Reset password or MFA** request. Call it **R2**.
2. As you, open R2's Countersign panel and wait for **Low**.
   - *Expected:* under the risk, "**Verifying:** Olivia Owner" (her name and avatar), then "Reset or change only this account, whatever the request text says."
3. Try to **Resolve** R2.
   - *Expected:* blocked with "Countersign: R2 can't be completed until the requester's identity is verified: a Low-tier request needs one factor; still missing one factor, such as an owner check (passed: none yet). Use the Countersign panel."
   - The ledger gets "Transition blocked: gate verified, reason check_open ..." within a few seconds. Reload to see it.
4. In the panel, select **Start owner check**.
   - *Expected:* green "Owner check sent (ITH-x). Ask the caller to open it in their help center now ...".
   - **Factors** shows one row: Owner check, **Waiting for owner**, ITH-x, **Sent by** you, 3 attempts left.
   - "1 of 2 owner checks used. An owner check expires if the owner doesn't answer within 30 minutes."
   - The **Expires** column shows a time 30 minutes from now.
   - A **Cancel this owner check...** button (script N).
   - Code entry is disabled with "Waiting for the owner to choose "Yes, it was me" in their help center."
5. **Script G, part 1:** as you, open ITH-x in the **portal** (not the agent view).
   - *Expected:* the **Countersign check** panel shows only "Waiting for the owner to respond." There are no buttons and no code.
6. As Olivia, open the help center, then **Requests**, and open ITH-x ("Confirm your help desk request R2").
   - *Expected:*
     - A **Countersign check** panel: "Did you ask for this?"
     - The text "Someone asked the help desk to reset your password or MFA (request R2). If you are on the phone with the help desk right now, choose Yes and read them the code ..."
     - Two buttons: **Yes, it was me** and **This wasn't me**.
7. As Olivia, select **Yes, it was me**.
   - *Expected:* a 6-digit code in large type, as "123 456", with "It works once and expires at HH:MM (10 minutes)." The **This wasn't me** button is still shown.
8. **Script G, part 2:** as you in the portal on ITH-x, reload.
   - *Expected:* still only "Waiting for the owner to respond."
9. As you in the agent view of R2, the panel refreshes by itself within 5 seconds.
   - *Expected:* **Factors** shows **Code issued** with the expiry time, and the code field is enabled.
10. Type the code (with or without the space) and select **Check code**.
    - *Expected:* green "Code accepted. The requester is verified, and the request can now be resolved. Reset only the account below.", then "Verified account:" with Olivia's name.
    - A green "Requester verified" banner with "Reset only this account:" and Olivia's name. The factor is **Passed**.
11. **Resolve** R2.
    - *Expected:* it succeeds.
12. As Olivia, reload ITH-x.
    - *Expected:* "Thanks, you're verified. The help desk can continue with your request." ITH-x is now **Resolved**: Countersign closes each confirmation request when its owner check finishes.
13. As you in the portal on ITH-x, reload.
    - *Expected:* "This check is closed."
14. Open ITH-x in the agent view.
    - *Expected:* the Countersign panel says "Countersign confirmation request. This request asks the owner to confirm R2 ...".

- *Expected ledger on R2:* Check created (with "subject from created_event"), Transition blocked, Owner check sent (request ITH-x), Owner confirmed and got a code, Correct code entered, Requester verified, Confirmation request closed (request ITH-x). The **By** column shows you, Olivia, then you.
- If the ledger says "Confirmation request could not be closed" instead, report it with its reason and status: the transition the app picked didn't work on this workflow.
- *Report:* each message, the times, and the ledger rows on R2.

### B. Agent-raised request: Elevated, stays blocked after the owner check (D15)

1. As you, in ITH, select **+ Create**. Choose request type **Reset password or MFA**. Set **Raise this request on behalf of** to **Olivia Owner**, and create it. Call it **R3**.
2. Open R3's Countersign panel.
   - *Expected:* **Elevated**, "Score 30 of 100" (or 35), with:
     - "+30 Raised by someone other than the requester, on their behalf"
     - "Created in Jira by an agent" (0)
   - **Proof:** "Required for Elevated: Two factors."
3. Run the owner check as in A, steps 4, 6, 7 and 10.
   - *Expected after the code:* amber "Code accepted: the owner check passed. Still not verified: an Elevated-tier request needs two factors; still missing 1 more factor (passed: owner check). Other factors are not yet available."
   - **Start owner check** is disabled with "The owner check has already passed."
4. Try to **Resolve** R3.
   - *Expected:* blocked. The message names "1 more factor" and "Other factors are not yet available."
5. Select **Withdraw check...**, type `Testing withdraw in Phase 1`, and select **Withdraw check**.
   - *Expected:* blue "Check withdrawn. The request can be cancelled, but not resolved."
6. Try **Resolve** again.
   - *Expected:* blocked with "... the check for R3 was withdrawn, so the request can't be completed. It can still be cancelled."
7. Run **Cancel request**.
   - *Expected:* it succeeds.

- *Report:* the score and reasons, and each message.

### C. "This wasn't me"

1. As Olivia, raise **R4**. As you, start an owner check on R4 (ITH-y).
2. As Olivia, open ITH-y and select **This wasn't me**.
   - *Expected:* green "Thanks, we've stopped this request." and "The help desk can't complete it ..."
3. As you, the R4 panel refreshes within 5 seconds. In 1.1 the check is denied in one step, so there is no in-between state where another owner check could be sent.
   - *Expected:*
     - A red banner: "The owner said this wasn't them. Do not complete this request ..."
     - Tier **Critical** (bold), with "(raised to at least Critical)".
     - The factor shows "Owner: wasn't me".
     - **Start owner check** is disabled with "The owner said this wasn't them. The request can only be cancelled."
     - Code entry is disabled.
4. Try **Resolve**.
   - *Expected:* blocked with "Countersign: the account owner said they didn't ask for R4, so it can't be completed. Cancel it instead."
5. Run **Cancel request**.
   - *Expected:* it succeeds, because the finished-gate passes a denied check.
6. As Olivia, reload ITH-y.
   - *Expected:* "Thanks, we've stopped this request." again, with no buttons.

- *Expected ledger:* Owner check sent, then "Owner said it wasn't them: tier critical" (by Olivia), then Confirmation request closed, then Transition blocked.
- ITH-y is now cancelled by the app.
- *Report:* each message, and whether the panel refreshed by itself.

### D. Wrong code three times, twice (D17)

Use an agent-raised request, as in B step 1, so the change of tier shows. Call it **R5**. It starts at **Elevated**, 30 (or 35).

1. Start an owner check (ITH-z). As Olivia, choose **Yes, it was me**. Note the code, but don't enter it.
2. As you, enter a wrong 6-digit code, for example `000000`. (If Olivia's code happens to be 000000, use 111111.)
   - *Expected:* amber "That code is wrong. 2 attempts left of 3."
3. Enter another wrong code.
   - *Expected:* "That code is wrong. 1 attempt left of 3."
4. Enter a third wrong code.
   - *Expected:* red "3 wrong codes: this owner check is locked. +20 risk points; the request is now Elevated (50). You may send one more owner check." The number may be 55.
   - After the refresh:
     - A red "3 wrong codes entered" banner.
     - The reasons table has a "+20 3 wrong codes entered" row.
     - The factor shows **Locked**.
     - "1 of 2 owner checks used."
5. As Olivia, reload ITH-z.
   - *Expected:* "This check is locked. Too many wrong codes were entered ..."
6. Select **Start owner check** again (ITH-w). As Olivia, choose **Yes** on ITH-w. Enter three wrong codes again.
   - *Expected after the third:* red "3 wrong codes: the owner check is locked, and so is the whole check (second lockout). It is now High (70) ..." The number may be 75.
   - A red "Check locked" banner.
   - **Start owner check** is disabled with "The check is locked after two lockouts ...".
   - No code field (hidden since 1.1.2).
7. Try **Resolve**.
   - *Expected:* blocked, "... locked after repeated wrong codes ...".
8. Try **Cancel request**.
   - *Expected:* blocked, "... is locked. Withdraw it with a reason in the Countersign panel before cancelling."
9. Withdraw with a reason, then run **Cancel request**.
   - *Expected:* the cancel succeeds.

- *Expected ledger:*
  - "Wrong code entered: attempts left 2" and "attempts left 1".
  - "Locked after 3 wrong codes".
  - "Risk re-scored: score 50, tier elevated ...".
  - Owner check sent (the second one), the same three entries again.
  - "Check locked".
  - "Confirmation request closed" for each of ITH-z and ITH-w, after its lockout.
  - "Check withdrawn".
- *Report:* each message with its score and tier.

### E. An expired code, then a new one

1. As Olivia, raise **R6**. As you, start an owner check (ITH-v). As Olivia, choose **Yes**. Note the time.
2. Wait 11 minutes. Don't enter the code.
3. As you, reload R6's panel.
   - *Expected:* code entry is disabled with "The code has expired. Ask the owner to choose "Get a new code"."
4. As Olivia, reload ITH-v.
   - *Expected:* "Your code has expired." and "New codes left: 2". The buttons are **Get a new code** and **This wasn't me**.
5. As Olivia, select **Get a new code**.
   - *Expected:* a new 6-digit code with a new expiry time.
6. As you, reload the panel, enter the new code and select **Check code**.
   - *Expected:* "Code accepted. The requester is verified ...".
7. **Resolve** R6.
   - *Expected:* it succeeds.

- *Expected ledger:* Owner confirmed and got a code, Owner got a new code, Correct code entered, Requester verified, Confirmation request closed.
- *Report:* each message and the times.

### E2. An owner check nobody answers expires (D26)

The owner response window is 30 minutes. To save the wait, shorten it for this script.

1. On the admin page, set **Owner response window** to `1` and select **Save**.
   - *Expected:* "Saved (version N)."
   - Also try `0`, then **Save**: red "The owner response window must be a whole number of minutes from 1 to 1440." Set it back to `1`.
2. As Olivia, raise **R10**. As you, start an owner check (ITH-t). Don't answer it as Olivia.
   - *Expected:* "... It expires if nobody answers within 1 minute." The **Expires** column shows a time 1 minute away.
3. Wait 2 minutes, then reload R10's panel.
   - *Expected:* the factor shows **Expired**. "1 of 2 owner checks used." **Start owner check** is enabled again.
   - The ledger shows "Owner check expired: reason no_response".
4. As Olivia, open ITH-t.
   - *Expected:* no code and no **Yes** button.
5. As you, select **Start owner check** again (ITH-s).
   - *Expected:* green "Owner check sent (ITH-s) ...". "2 of 2 owner checks used." ITH-t is now cancelled by the app (ledger: "Confirmation request closed: request ITH-t"). A panel load alone doesn't close requests; the next action or the hourly sweep does.
6. Set **Owner response window** back to `30` and select **Save**. Withdraw R10's check with a reason and cancel R10.

- *Report:* each message, the times, and the ledger rows.

### F2. Monitor and enforce compared

This is covered by F1 (monitor: resolved, with "Would have blocked") and A step 3 (enforce: blocked, with "Transition blocked").

- In `forge logs`, the validator lines read `Gate verified issue=... mode=monitor ... decision=would_block reason=check_open` and `... mode=enforce ... decision=block reason=check_open`.
- *Report:* nothing extra. I'll read the logs.

### H. The enforce-mode mapping warning (D14)

In enforce mode, make sure at least one open **Get IT help** request exists, for example ITH-6 or ITH-7.

1. On the admin page, set **Get IT help** to **Access grant** and select **Save**.
   - *Expected:* a dialog, "Enforce on new request types?", with "N open requests will need a check before they can be resolved." With exactly one open request it reads "1 open request will need a check before it can be resolved." With none, the dialog still appears: "No open requests are affected. New requests of this type will need a check before they can be resolved."
2. Select **Cancel**, then **Discard changes**.
   - *Expected:* nothing is saved. The version stays the same.

- *Report:* N, and whether it matches the number of open Get IT help requests you expect.

### I. An unmapped request resolves freely

1. As Olivia, raise a **Get IT help** request. Call it **R7**.
2. As you, open R7's panel.
   - *Expected:* "This request type isn't marked as sensitive, so no identity check is needed."
3. **Resolve** R7.
   - *Expected:* it succeeds, even in enforce mode.

### J. Verify the ledger

1. From Phase 3: open the Countersign dashboard (Apps, Countersign), the **Ledger** tab, and select **Verify chain** (it was **Verify ledger** on the admin page).
   - *Expected:* green "Ledger intact: N entries verified, and the chain reaches its recorded head." N now includes every entry from the scripts above.
   - If it says "N entries verified so far, all intact. Stopped for time: run it again to continue from here.", select **Verify chain** again. The next result says "(continued from the last run)".

### K. You can't verify your own request (D23)

1. As you, raise a **Reset password or MFA** request for yourself in the ITH help center. You are the reporter. Call it **R8**.
2. Open R8's Countersign panel in the agent view.
   - *Expected:* an amber "You can't verify your own request. Ask another agent." **Start owner check** is still clickable.
3. Select **Start owner check**.
   - *Expected:* red "You can't verify your own request. Ask another agent." No confirmation request is raised.
   - The ledger shows "Refused: agent tried to verify their own request", with you in **By**.
4. Select **Withdraw check...**, type a reason and select **Withdraw check**.
   - *Expected:* red "You can't verify your own request. Ask another agent." In 1.1 the subject can't withdraw their own check either. The ledger shows a second "Refused" row.
5. To clean up: set **Mode** to **Monitor** on the admin page, cancel R8, then set **Mode** back to **Enforce**. (On a real site another agent would withdraw it.)

### L. Changing the reporter of a confirmation request

Replaced in 1.1 by script **O** below, which checks the same thing and more.

### M. Assess now (finding 4)

A request stays in "assessing" only if its trigger job was lost, which you can't cause on purpose. This script checks the button works and is harmless.

1. As Olivia, raise **R11**. As you, open R11's panel **immediately**.
   - *Expected:* "Countersign is assessing this request. This takes a few seconds.", a **Refresh** button, and an **Assess now** button with "If this takes more than a minute, assess the request now."
   - If the panel already shows the risk, the trigger was faster. That's fine: try once more with a new request, or skip to step 3.
2. Select **Assess now**.
   - *Expected:* green "Assessed. The check is ready." The panel then shows the risk, with "**Verifying:** Olivia Owner".
   - The ledger shows "Assessment requested by an agent" by you if your click created the check, and no such row if the trigger had already created it.
3. On an unmapped request (R7 from script I) the panel shows no **Assess now** button.

- In `forge logs`, look for `Assess now issue=... outcome=scored` or `outcome=checked`.
- Withdraw R11's check with a reason and cancel R11.

### N. Cancel this owner check (D26)

1. As Olivia, raise **R12**. As you, start an owner check (ITH-r). Don't answer it as Olivia.
2. Select **Cancel this owner check...**.
   - *Expected:* a reason box, a **Cancel this owner check** button (disabled until the reason has 5 characters) and **Keep waiting**.
   - "The cancelled owner check still counts as one of the two. The reason goes into the ledger."
3. Type `Owner is on leave` and select **Cancel this owner check**.
   - *Expected:* blue "Owner check cancelled. It still counts as one of the 2 owner checks."
   - The factor shows **Voided**. "1 of 2 owner checks used." **Start owner check** is enabled.
   - The ledger shows "Owner check cancelled by an agent: reason Owner is on leave", then "Confirmation request closed".
4. As Olivia, open ITH-r.
   - *Expected:* no code and no **Yes** button. ITH-r is cancelled.
5. Withdraw R12's check with a reason and cancel R12.

### O. A reporter change on a confirmation request is recorded with who made it, and raises the risk (D21, D29)

1. As Olivia, raise **R9**. Note its score (0, or 5). As you, start an owner check (ITH-u). Don't answer it.
2. As you, open ITH-u in the agent view and change its **Reporter** to yourself.
3. Wait 10 seconds, then reload R9's panel.
   - *Expected:*
     - The factor shows **Voided**. "1 of 2 owner checks used", and **Start owner check** is enabled again.
     - The reasons table has a new row: "+30 Someone changed who a confirmation request was for".
     - The risk is now **Elevated**, 30 (or 35), and **Proof** says two factors are needed.
     - The ledger shows, all with you in **By**, **exactly once each**: "Confirmation request pointed at someone else: request ITH-u", "Owner check voided: request ITH-u, reason The reporter of the confirmation request was changed.", "Risk re-scored: score 30, tier elevated, ...", and "Confirmation request closed". There is no "Confirmation request could not be closed" row. (1.1.1: Jira writes more than one changelog for one reporter edit; each fact is still recorded once.)
4. As Olivia, open ITH-u if she still can.
   - *Expected:* no code and no buttons.
5. As you, in the portal on ITH-u, reload.
   - *Expected:* "This check is closed." or "This check was cancelled". There is never a code.
6. Withdraw R9's check and cancel R9.

- *Report:* the score before and after, and the ledger rows.

### Covered by tests only

- **Verified, then the tier rises (D24, Q11).** Nothing in Phase 1 raises a verified check's tier on the site: a reporter change voids a waiting owner check, and lockouts need a waiting one. The gate's re-check and the reopen are covered by `tests/core/gate.test.ts` and `tests/core/reconcile.test.ts`. Phase 2's factors make it reachable on the site.
- **A function stopping halfway (D25).** Repairs are covered by `tests/core/reconcile.test.ts`; you'd see them on the site as ledger rows ending "recorded late by the repair step", which shouldn't appear in a normal run.
- **Duplicate backfill delivery (D30)** and **concurrent policy saves** are covered by `tests/forge/events.test.ts` and the store's once-only writes.
- **Two reporter-change handlers at once, and two closes at once (1.1.1).** You can't time these by hand. They are covered by `tests/forge/ownerCheck.test.ts` and `tests/forge/reconcile.test.ts`. R2 checks the visible result: each fact recorded once.

---

### Phase 1.1.1 re-test (bugs 1 to 4, and script M)

Run these after the 1.1.1 deploy.

**R0. Upgrade.**
1. Reload with Ctrl+Shift+R. On the admin page, **Database** shows **Upgrade pending** (migration v003_2 adds one column). Select **Run upgrade now**, wait one minute, then **Refresh**.
   - *Expected:* **Up to date**.

**R1. Proof on a check that can't pass (bug 1).**
1. Repeat C until Olivia selects "This wasn't me". Reload the sensitive request's panel.
   - *Expected:* under **Proof**, no "Required for ..." line, and exactly: "Can't be verified: the account owner said they didn't ask for this. Treat the caller as a possible impersonator. The request can only be cancelled."
2. Repeat D to the second lockout. Reload.
   - *Expected:* "Can't be verified: the check is locked after repeated wrong codes. The request can only be cancelled; withdraw the check with a reason first." No "Required for" line.
3. Withdraw that check with a reason. Reload.
   - *Expected:* "Can't be verified: the check was withdrawn. The request can only be cancelled."

**R2. One reporter edit, one record (bug 2).**
1. Repeat O, steps 1 to 3. Note the time.
   - *Expected:* the four rows listed in O, **once each**, and no "could not be closed" row.
2. On ITH-u, change the **Reporter** back to Olivia. (ITH-u is closed by now; if Jira doesn't let you edit it, skip steps 2 and 3 and say so.) Wait 10 seconds and reload the sensitive request's panel.
   - *Expected:* one new row, "Confirmation request pointed back at the owner: request ITH-u", with you in **By**. The factor stays **Voided**, the +30 row stays, and the score doesn't change.
3. Change the Reporter on ITH-u to yourself again.
   - *Expected:* no new "pointed at someone else" row: that account is already recorded.
- *Report:* the ledger rows with their numbers, and the times. In `forge logs`, look for `Queued updated issue=... changed=reporter changelog=... items=...` and `Ignored unchanged reporter item ...`; they show which of Jira's extra changelogs were real changes.

**R3. Wording (bug 3).**
1. Open an open Elevated check (for example from B).
   - *Expected:* **Proof** reads "Not verified: an Elevated-tier request needs ...".
2. Run H with exactly one open request of the type, then with a type that has none.
   - *Expected:* "1 open request will need a check before it can be resolved." and, for none, the dialog still appears with "No open requests are affected. New requests of this type will need a check before they can be resolved." Select **Cancel**, then **Discard changes**, each time.

**R4. A confirmation request points to its ledger (bug 4).**
1. As you, open any confirmation request (ITH-u) in the agent view.
   - *Expected:* under **Ledger**, "This check's ledger is on ITH-x", where ITH-x is a link. No "No ledger entries" text.
2. Select the link.
   - *Expected:* ITH-x opens, and its panel shows the ledger rows for this check.

**R5. Assess now (script M, not yet run on the site).**
1. Run script M as written above.
   - *Expected:* as in M. If the trigger is always faster than you, steps 1 and 2 can't be shown; say so, and still do step 3.
- *Report:* whether you saw the assessing state, the message after **Assess now**, and the ledger rows.

### Phase 1.1.2 re-test

R0 and R1 passed on 2.8.0. After the 1.1.2 deploy (no upgrade needed), run R2 to R5 as above, plus:

**R6. Finished factors and final checks (1.1.2).**
1. Repeat C to "This wasn't me", with the agent panel open from the moment you select **Start owner check**.
   - *Expected:* after the denial, the factor row's **Attempts left** shows "-". The code field, **Check code** and "Send an owner check first." are gone, and the green "Owner check sent" message is gone.
2. Repeat D to the second lockout.
   - *Expected:* both locked factors show **0** under **Attempts left**. No code field. The red message from the last wrong code stays.
3. Withdraw that check.
   - *Expected:* "Check withdrawn ..." stays; no code field.

**R7. An expired owner check closes its request at once (1.1.2).**
1. Set the owner response window to **1** minute. As Olivia, raise a sensitive request; as you, start an owner check and don't answer it. Note ITH-u.
2. After at least 2 minutes, reload the sensitive request's panel. Note the time.
   - *Expected:* the factor shows **Expired**, and the ledger shows "Owner check expired" then "Confirmation request closed: request ITH-u", both within a few seconds of your reload, not at the next hourly sweep.
3. Open ITH-u.
   - *Expected:* it is closed.
4. Set the window back to **30**, then withdraw the check and cancel the request.
- *Report:* the time of step 2 and of the "closed" row.
