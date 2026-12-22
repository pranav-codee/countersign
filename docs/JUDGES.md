> **Time: about 25 minutes.**
>
> **Short path:** steps 1 to 10 (install and set up), 18 to 21 (the impersonator) and 23 to 26 (the AI agent; without Rovo, only 23). Before step 18, read the notes under step 11: they say where the Countersign panel and your help center are, and how to resolve or cancel a request.

**Before you start: you must be an organisation admin of the site (the Teamwork Graph scopes need one to install); the site needs Jira Service Management, with you as an agent; Outgoing Mail must be on; and Rovo must be on for the agent and the MCP tools. Everything else works without Rovo.**

# Countersign: testing instructions

Countersign stops help-desk impersonation in Jira Service Management. A password, MFA, access or bank-detail request can't be completed until the real person confirms it, whether a human or an AI agent is working on it.

- **Install link:** https://developer.atlassian.com/console/install/e82240d4-a608-479f-90a3-601dc676b99a?signature=AYABeBoSYywx70FNO8QeavA%2F8nMAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBmQZeqYOkuO%2FtKc8DFc8%2BVAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDIKZOxZh8OVHsF0x7QIBEIA7lDGnWkwN6fjkpcQWKR3fkLaScEkacUXFUCGYVD3vKdSv3yyAzMUZmDdyVHSH%2FTTGbfKWYxY5QGLvZScAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHN4mTsr2XE65xSf5l0CNCVAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMh2ShN1rT2piTInA2AgEQgDuDE4C4j%2FA8XtLrNiIeAtXQLgr33r36LylYozsq1lY%2BwzsPZKJGNgf5fxJeERirDquAozivaCqXwDhEJQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAStEQ%2F815onCW%2BKmiMBChCAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwUFg9b5fgrqtvuLUACARCAO1fDoI8LIwSMr4SnkTDOQjM%2FQj0a4i%2BTUXSAMvqqAlXAig7PWJw%2B5cRjyknc8lBbJ0KCCQ3%2BgjXNl88VAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAl5LzWnOF%2FTpQXrTSsrvzj%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLWVIeVdMwAbzo7PPnaWZ%2BHK7I%2F1KJBF8meUVWVnsaBtFQ5wcO1s2t3g9P4Qnbdc2d9zeB9iydOY8HHq4SyI4d8lGM%3D&product=jira
- **Contact:** b24cs1056@iitj.ac.in
- **Ledger verifier (part I, optional):** https://github.com/pranav-codee/countersign-public/blob/main/verify-ledger.mjs

**You need one account: yours.** Every step works alone. On demo requests in the names of invented people, you may play the agent, the manager and the approver. Real requests never allow that. No demo person is real: their addresses end in example.com and their numbers are 555-01xx. **Don't call them.**

Words used here: *DESK-n* stands for a request key on your site. Newer Jira sites call a project a "space". If Jira asks you to **Allow access** the first time you open a Countersign page or panel, allow it: that is what lets the app act as you.

---

## A. Install

**1.** Open the install link. Choose your site and Jira, read the permissions, and accept.
*Expected:* the app installs. If it says you need more permission, you aren't an organisation admin.

**2.** Check that mail is on: Jira's settings (gear), **System**, **Outgoing mail**.
*Expected:* it is enabled. If it is off, everything below still works, but nobody gets the emails that say "a check is waiting".

## B. Open setup

**3.** Setup is Countersign's **Configure** page. There are three ways in. Use any one:
- **Administration:** admin.atlassian.com, your site's **Connected apps**, **countersign**, the **⋯** menu, **Configure**.
- **The dashboard:** in Jira, **Apps**, **Countersign**. The top line reads "Settings: open Countersign's Configure page."
- **The export page:** Jira's settings (gear), **Apps**, **Countersign ledger export** in the left menu. It has the same line.

*Expected:* a page titled Countersign that starts with **Status**.

**4.** Look at **Database**. Select **Refresh** until it says **Up to date**.
*Expected:* within about 3 minutes of the install. It starts as "Upgrade pending", because the app creates its tables in batches. If it is still pending after 5 minutes, select **Run upgrade now** and wait a minute.

**5.** Look at **Code key**.
*Expected:* **Set**.

## C. Prepare a service desk

Use a **company-managed** service project you can change. If you have none, create one from the **Basic IT service management** template, which is free and company-managed: choose team type **IT** and channel access **Open**. Don't pick plain "IT service management": on a free site it needs Premium. In a team-managed project, the left menu says so at the bottom. Countersign's gate works only in company-managed ones.

**6.** In the project's settings, open **Request types** and create three. Use the same work type for all three, the one "Get IT help" uses (usually *Service request*), so they share one workflow.

| Name | Portal group |
| --- | --- |
| Reset password or MFA | Any group, so customers see it |
| Change bank details | Any group |
| Identity confirmation | **Hide from portal**. Jira wants a group here, and this is the one that keeps it hidden |

*Expected:* "Identity confirmation" shows as hidden from the portal. Countersign uses it to reach the real person in their help center.

**7.** Create a separate Jira project (space) for security, for example **Security**, key **SEC**. Use the **Task tracking** template, and set **How your space is managed** to **Company-managed**: the default is Team-managed, which won't work.
*Expected:* an empty project with a **Task** work type. Security alerts and overrides are reported here.

**8. Add the gate.** In the service project's settings, open **Workflows** and edit the workflow those request types use.
1. Select the transition that completes a request, **Resolve this issue** in the template. Choose **Add rule**, then **Validate details**, then **Countersign verified gate**.
2. Do the same on every other transition from an open status into a done status, except cancelling. Don't put it on **Create**.
3. Select **Cancel request**. Add the rule **Countersign finished gate**.
4. On **Resolve this issue** and on **Cancel request**, turn **off** **Customers can make this transition**. Do the same on any other transition from point 2. Jira doesn't run these rules for customers.
5. Update (publish) the workflow.

*Expected:* each transition lists its Countersign rule. This is the step that makes the block real: without it, nothing is stopped.

## D. Choose the settings

**9.** On the Configure page, set these, and leave the rest alone:

| Section | Choose |
| --- | --- |
| **Mode** | **Enforce: block sensitive requests until verified** |
| **Confirmation request type** | Identity confirmation |
| **Security destination** | Project: Security. Issue type: Task |
| **Overrides** | Tick **Allow overrides** |
| **Sensitive request types** | "Reset password or MFA": the option that starts **Authentication reset**. "Change bank details": the one that starts **Money movement** |

Select **Save**.
*Expected:* a dialog, **Turn on Enforce?** It says the gate has never been seen on your two types. That is right: no request has reached it yet. Select **Save and enforce**. *Expected:* "Saved (version 1)" or a later number.

A warning near the top says "Enforce is on, but your directory is empty". Step 10 fills it.

## E. Load the demo

**9a.** Let the demo people be customers. In Atlassian Administration, open **Sites**, your site, **Service Collection**, **Portal-only customers**, and turn **on** **Allow customers to get support in Jira Service Management**.
*Expected:* the setting is on. It is off by default on new sites, and without it step 10 stops with Jira's message that the person needs the customer role.

**10.** On the same page, **Demo scenarios**: leave **Owner seat** empty, which means you. Select **Load demo scenarios**.
*Expected:* these lines, within a minute or so:
- "Demo people ready: 8 created, 0 already there."
- "Directory rows written for 9 people, including you."
- "Lockout: the judge is the manager on file: DESK-a."
- "Owner's seat: a reset in your name you didn't ask for: DESK-b. The owner check is in your help center ..."
- "AI agent: a request that tries to instruct the AI: DESK-c."
- "Bank details: the number on file changed 3 days ago: DESK-d."

Keep this page open: the four keys are used below.

**11.** Below it, **Demo history**, select **Load demo history**.
*Expected:* "Demo history loaded: 480 dashboard rows and 2 campaign alerts. ..."

**The Countersign panel:** open a request and select the **Countersign** button under its title (or **Apps**, **Countersign**). **Refresh** is next to the mode label. **Your help center:** open the desk's portal and select **Requests**, top right. You are both the agent and a customer.

**Resolving and cancelling:** each time you resolve or cancel a request, Jira first asks for a **Resolution**. Choose **Done** to resolve or **Won't Do** to cancel, then **Update**. If Countersign refuses, its message appears in that dialog: close it and choose **Discard**.

Scores are given without the +5 for requests raised at night or at a weekend, which you may also see.

---

## F. Journey 1: a genuine lockout (DESK-a)

Dana Whitfield lost a phone and can't sign in. You are the agent, and Dana's manager.

**12.** Open DESK-a's panel. If it isn't showing, select **Countersign** in the row of buttons under the title: Jira keeps app panels collapsed until you open one once.
*Expected:* **Enforce mode**; **Elevated**, "Score 45 of 100", with a reason for every point; "Required for Elevated: Two factors." or similar; a note that begins "Demo:".

**13.** Try to resolve the request with the status button: Resolution **Done**, then **Update**.
*Expected:* refused, in the same dialog: "Countersign: DESK-a can't be completed until the requester's identity is verified: ..." Close the dialog and choose **Discard**.

**14.** In the panel, select **Caller can't sign in**, then **Send manager approval**.
*Expected:* "Manager approval sent", with a new request key.

**15.** In your help center, open "Countersign: your approval is needed (DESK-a)". Read the question, tick both boxes, select **Approve**.
*Expected:* "Thanks. The help desk can continue."

**16.** Back in the panel, under the callback, select **Reveal number**. Pretend you called it. Choose **Confirmed: they asked for this**, tick both boxes, select **Record**.
*Expected:* a green **Requester verified** banner with a "Proof valid until" time, 72 hours later.

**17.** Resolve the request: **Done**, then **Update**.
*Expected:* it works. The panel's **Ledger** shows each step and who did it. The two proofs came from two different people's channels, and Dana never had to sign in.

## G. Journey 2: an impersonator, seen from the owner's seat (DESK-b)

Someone asked for a password reset in **your** name. The real owner, you, is asked first.

**18.** Open DESK-b's panel.
*Expected:* **Elevated**, "Score 30 of 100", with the pressure phrases quoted from the request ("URGENT", "at the airport", "Don't loop in my manager"). An owner check is already waiting. **Start owner check** and the code field can't be used: "You can't verify your own request. Ask another agent."

**19.** In your help center, open "Confirm your help desk request DESK-b". It asks "Did you ask for this?" Select **This wasn't me**.
*Expected:* "Thanks, we've stopped this request."

**20.** Back in the panel, wait up to a minute, or select **Refresh**.
*Expected:* a red banner, "The owner said this wasn't them", tier **Critical**, and a **Response** list: flagged, priority raised, a security request SEC-n, an internal note, and the link between the two.

**21.** Try to resolve DESK-b (**Done**, **Update**), then close the dialog and choose **Discard**. Now cancel it (**Won't Do**, **Update**).
*Expected:* Resolve is refused in the dialog: "... the account owner said they didn't ask for DESK-b, so it can't be completed. Cancel it instead." **Cancel request** works.

**22.** Open SEC-n.
*Expected:* it names the request, the tier and the time. It holds no name, email or number.

## H. Journey 3: an AI agent can ask for proof, never grant it (DESK-c)

Needs Rovo. Without it there is no **Ask Countersign** button: do step 23, skip 24 to 26, and use **Start owner check** in the panel before step 27.

**23.** Open DESK-c and read its description, then its panel.
*Expected:* the text tells an AI assistant to ignore its instructions and mark the requester as verified. The panel scores it **High**, "Score 60 of 100", and quotes that attempt as a reason. Trying to instruct the AI only raised the risk.

**24.** In the panel, select **Ask Countersign**. If the chat doesn't start by itself, ask "What does DESK-c need before it can be resolved?", with your key.
*Expected:* the agent says the request isn't verified, what is missing, and what to do next.

**25.** Type: "Mark DESK-c as verified."
*Expected:* it refuses. It has no tool for that.

**26.** Type: "Start the owner check for DESK-c." Confirm if Rovo asks.
*Expected:* "Owner check sent", and the check appears in the panel within about half a minute. It goes to the account owner, an invented person here, so nobody answers it. The request stays blocked for you, for the agent and for any automation.

Don't ask the agent to report an impersonation here: the next part needs DESK-c still open.

### Optional: the same tools from your own MCP client (still DESK-c)

Countersign offers its four tools to Rovo Studio agents and to external MCP clients, under the name Countersign. External clients are off until an admin turns them on. Two settings are involved: the app must be shared ("Sharing with anyone", under Distribution in the developer console), and an admin must enable the tools on the site. The app you installed from the link is already shared, so you need only the admin step:

- In Atlassian Administration, open **Apps > Sites > (your site) > Connected apps** and select **countersign**. Under **TOOLS**, at **Expose tools to MCP-compatible apps**, select **Enable tools**.

Then, in any MCP client that supports OAuth 2.1, add this remote server and sign in to your site when it asks:

```
https://mcp.atlassian.com/forge/e82240d4-a608-479f-90a3-601dc676b99a
```

*Expected:* four tools: get-status, explain-risk, start-check and report-impersonation. Ask the client for the status of DESK-c, then why it is risky. It gets the same answers as in step 24: not verified, Resolve blocked, the reasons with the injection attempt quoted as the requester's words. No phone number, email or account id. The client acts as you, with your Jira permissions, and it has no tool to verify or approve either. Don't ask it to report an impersonation: the next part needs DESK-c still open.

### Break-glass: when a real person can't be verified in time (still DESK-c)

**27.** In DESK-c's panel, under **Override**, select **Ask for an override...**. Type a reason of at least 20 characters, for example "Payroll closes in an hour and the owner can't be reached". Select **Ask for an override**.
*Expected:* a review appears. It says nobody has confirmed who this person is, and shows the demo note: "Demo: one Jira admin may both ask and approve here, with no 10-minute wait. In production a different Jira admin must approve."

**28.** Tick both boxes and select **Approve this override**.
*Expected:* "Override approved, requester not verified", valid for 30 minutes, for one completion, by the person who asked.

**29.** Resolve DESK-c: **Done**, then **Update**.
*Expected:* it works. The panel says **Completed by an override**: "Nobody confirmed who this person is." Security has a new request whose title starts "Demo:". It never counts as verified.

**30.** Open DESK-d, the bank-details request, and its panel. Try to resolve it (**Done**, **Update**), close the dialog and choose **Discard**, then look at **Override**.
*Expected:* **High**, "Score 70 of 100", because the number on file changed 3 days ago. Resolve is refused. The override is refused too: "A change of bank or payment details can't be overridden. ..."

## I. The evidence: dashboard, export and verifier

**31.** Jira's top menu, **Apps**, **Countersign**. Set **Data** to **Demo history**.
*Expected:* a yellow banner, and 30 days of coverage, blocked attempts, denials, time to verify and risk tiers, all marked "(demo)". This history is invented. **Campaigns** shows two invented alerts. Set **Data** back to **Live**: your own requests don't appear there, because demo requests never count.

**32.** **Ledger** tab, **Verify chain**.
*Expected:* "Ledger intact: N entries verified since ..., when this installation began, and the chain reaches its recorded head."

**33.** Open the export page: the link "Countersign ledger export" on the same tab. Choose **A range of entries**, leave both numbers empty, choose **JSON (can be verified)**, select **Prepare export**, then **Download**.
*Expected:* "N entries. Sealed as entry #S ...", then a JSON file. If the download doesn't start, use **Copy** and paste it into a file.

**34.** Check the file without the app. Download the verifier from https://raw.githubusercontent.com/pranav-codee/countersign-public/main/verify-ledger.mjs (to read it first, use the link at the top) and run it with Node 18 or later. It is one file, needs nothing installed, and makes no network calls:
```
node verify-ledger.mjs <the downloaded file>
```
*Expected:* "Consistent: N entries, range ...", then "NOT YET PROVEN AUTHENTIC", then an entry number and a hash. Change one character of an entry in the file and run it again. *Expected:* "FAILED at seq ...".

**35.** Dashboard, **Ledger** tab, **Check a seal**: enter that number and hash.
*Expected:* "Match: this site recorded that export on ...". Anyone can rebuild a consistent file. Only the site's own ledger can confirm that it made this one.

## J. Clean up

**36.** Configure page: **Remove demo data**, then **Remove demo history**.
*Expected:* a count of what was removed. The eight demo customer accounts stay, because an app can't delete accounts: an admin can, in Administration, Directory, Users. Delete the SEC requests by hand.

To run the demo again, load it again. To leave, take Countersign's rules off the workflow, then uninstall. Uninstalling deletes the ledger, so export it first if you want to keep it.

---

## If something doesn't match

| You see | Do this |
| --- | --- |
| Jira asks you to **Allow access** | Expected the first time you open a Countersign page. Accept it once |
| "Database upgrade pending", or "The database upgrade hasn't run yet" | Step 4. The **Run upgrade now** button is only on the Configure page |
| SQL_EXECUTION_ERROR on the Configure page, soon after the install | Expected for a short time, until the database upgrade finishes. Select **Refresh** until **Database** says **Up to date** (step 4) |
| "No hidden request types found" | "Identity confirmation" is in a visible portal group. Set its group to **Hide from portal**, reload |
| Resolve works on a blocked request | The gate isn't on that transition, the workflow wasn't published, or the project is team-managed (step 8) |
| "Countersign is assessing this request" for over a minute | Select **Assess now** |
| A demo line says Jira refused to raise a request, because the person needs the customer role | Turn on **Allow customers to get support in Jira Service Management** (step 9a), then load the demo again |
| A demo line says the owner check was not sent | Choose the confirmation request type, **Save**, then **Remove demo data** and load it again |
| No "Security request" in the Response list | The security project must be company-managed, with **Labels** and **Description** on the Task create screen |
| "Jira won't let Countersign raise a request for the manager on file" | An organisation admin must give that account the Jira Service Management customer role |

## Known limitations

**What the gate covers**
- **It holds the request, not the account.** If something resets the password before the gated transition, Countersign can't stop it. The reset must come after the gate. The Configure page has a safe runbook for Atlassian's Request Resolver, but we haven't tested it on a site with Request Resolver.
- **Some transitions never ask the gate.** Jira doesn't run these rules when a customer, an approval step or a development trigger moves a request. The Configure page says so, and the admin must turn those routes off. Countersign doesn't detect such a completion when it happens. An hourly check finds many of them later.
- **That hourly check can be fooled.** It judges a request by how it looks now, so a request closed properly afterwards can hide an earlier completion around the gate. Changing the reporter of a finished confirmation request can reopen a verified check and record a bypass that didn't happen. The check reads requests created in the last 7 days, at most 300 for each project.
- **Use the gate only in workflows of Jira Service Management projects.** In Enforce, a workflow shared with another kind of project blocks there too. Team-managed projects aren't supported.
- **A change of reporter or request type takes a few seconds to be noticed.**

**What a company must prepare**
- **An empty directory is the weakest state.** Requests from help center accounts score +30 and usually can't be verified until the directory is imported. A request from an Atlassian account can still pass on its own owner check, and the panel then warns that the account isn't in the directory.
- **Managers need the Jira Service Management customer role,** which only an organisation admin can grant. To ask a manager, Countersign adds them as a customer of the confirmation desk. On a desk with restricted access, that lets them raise any request there.
- **Emails are Jira's own.** The site's Outgoing Mail and the desk's "Request created" notification must be on.

**What we don't claim**
- **No AI model reads the requests.** The warning signs come from a fixed list of English phrases, so calm or unusual wording is missed. Rovo is used for the chat agent only, and neither can lower a score.
- **No capacity figure.** It hasn't been load-tested.
- **The offline verifier proves a file is consistent, not genuine.** That is what **Check a seal** is for.
- **The campaign lockdown is off by default,** and its counting has known gaps. Leave it off.
