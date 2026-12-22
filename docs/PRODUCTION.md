# From this tree to a production installation link

Every step, in order. You run all of them: they need your Forge login, your secret or the developer console. Run commands in the app folder, in **Git Bash**, not PowerShell: step 5 pipes a value, and the syntax is bash.

Status on 18 Dec 2026: **production is live. Steps 1 to 10 are done, except the Devpost form (step 10);** that and step 11 onwards are still to do.

| | Version | Runs on Atlassian (`forge eligibility`) |
| --- | --- | --- |
| Production | 2.0.0, commit `0c5811b`, deployed 18 Dec | Eligible, 18 Dec |
| Development | 4.12.0 | Eligible, 18 Dec |

Sharing is on for anyone, with Jira ticked, and the installation link is in `docs/JUDGES.md`.

**Never press "Generate new link" in the developer console. It kills this link, the one the judges have, and can't be undone.**

Steps marked *(docs)* come from Atlassian's pages (listed at the end).

**Order that can't change:** key, then deploy, then sharing, then the first install. An app installed before the key is live can't send an owner check.

## A. Check the tree

**1. Commit first.** You want to be able to name the exact commit that production runs.
```
git status --short
git log -1 --oneline
```
*Expected:* no changed files. Write the commit down.

*Result, 18 Dec:* production runs **`0c5811b`**, committed and pushed before the deploy.

**2. Build and test.** `static/ledger-export/build` isn't in git, so a deploy without the build ships an old or missing export page.
```
npm ci
npm run build:ledger-export
npm run lint && npm run typecheck && npm test && npm run format:check
forge lint
```
*Expected:* all pass; `static/ledger-export/build/index.html` exists. Any failure is real: stop.

**3. Deploy this tree to development, and check eligibility there.**
```
forge deploy -e development --non-interactive
forge eligibility -e development
```
*Expected:* no scope or permission prompt, then "The version of your app [4.x.x] that's deployed to [development] is eligible for the Runs on Atlassian program." Keep a screenshot for the video. If it says "not eligible", stop: the output lists why.

On the development site, also re-check BG-13 step 4 (`docs/TESTING.md`).

*Result, 18 Dec:* 4.12.0 is eligible, and BG-13 step 4 passed on it.

## B. The production key

**4. What production needs.** One variable. Nothing else in the code reads the environment.

| Variable | Needed by | If it is missing |
| --- | --- | --- |
| `COUNTERSIGN_CODE_KEY` | Codes, phone numbers, caller numbers, the demo directory. At least 32 characters | Status shows **Code key: Missing**. The gate still blocks, but owner checks, numbers and the demo are refused |

Development's value isn't copied to production *(docs)*. Use a new value. **Set it once:** stored numbers and codes can't be read with another key, and there is no way to change it yet (audit C29).

**5. Set it.** Choose one way. Neither prints the value.

- **With a copy in your password manager (recommended).** Let the password manager create 44 or more random characters, then:
  ```
  forge variables set --encrypt -e production COUNTERSIGN_CODE_KEY
  ```
  *Expected:* it asks for the value. Paste it and press Enter.
- **With no copy anywhere.** This creates a value and passes it straight to Forge. Nobody can ever read it back:
  ```
  node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | forge variables set --encrypt --read-secret-value -e production COUNTERSIGN_CODE_KEY
  ```

**6. Check it is there.**
```
forge variables list -e production
```
*Expected:* `COUNTERSIGN_CODE_KEY`, marked encrypted, no value shown. Never put the value in a file, a chat or a command's arguments.

## C. Deploy

**7. Deploy to production.** A variable takes effect only from the next deploy *(docs)*, so this must come after step 5.
```
forge deploy -e production
```
*Expected:* lint passes, then the deploy succeeds and says the version is eligible for Runs on Atlassian. Versions are counted per environment, so the number is a new, low one, not 4.x *(docs)*.

If it stops with `MAJOR_VERSION_RULE`, read what it lists. On the first production deploy there is no installed site, so approving is safe as long as the scopes are the ten in `manifest.yml`:
```
forge deploy -e production --approve MAJOR_VERSION_RULE
```

*Result, 18 Dec:* version **2.0.0**. The deploy said "new scopes". That is expected: an early production 1.x already existed, so this was a new major version, not the first one. **Don't run `forge install --upgrade` on the development site because of that message:** production must not be installed there (step 12).

**8. Check eligibility in production.**
```
forge eligibility -e production
```
*Expected:* "... deployed to [production] is eligible for the Runs on Atlassian program." Screenshot it.

*Result, 18 Dec:* 2.0.0 is eligible.

## D. Share it

**9. Open the developer console:** https://developer.atlassian.com/console/myapps/, then **countersign**.

1. **Settings:** check the name, the description and the avatar. A judge sees them on the consent screen. The name is lower-case `countersign` today. If you change it here, also change it in `docs/JUDGES.md`, step 3.
2. **Distribution**, then **Edit** under Distribution controls. Choose **Sharing**, not "Sharing within organization": that one refuses everyone outside your organisation, judges included.
3. Fill in the app details. **Does the app store personal data?** Yes. The text is ready in `docs/PLAN.md`, "Things you might have missed", "Personal data question".
4. Choose **Jira** as the Atlassian app to install on. The modules are Jira and Jira Service Management modules, and the app is installed on Jira.
5. **Save changes.**

*Expected:* the status is **Sharing**, and an installation link appears.

- **Don't submit it for a Marketplace listing, and don't add a licence to the manifest.** Either one stops the installation link from working *(docs)*.
- **Never press "Generate new link".** It kills the link judges have, and can't be undone *(docs)*.

**10. Copy the link** into `docs/JUDGES.md` (replace `INSTALL_LINK`) and into the Devpost form. Open it in a private window while signed out. *Expected:* it asks you to sign in, then shows the app's name and permissions, not an error.

*Result, 18 Dec:* signed out, it reaches Atlassian's "Log in to continue" page, with the install as the continue target. What comes after the sign-in is seen in step 13. The link is in `docs/JUDGES.md`. **Pending:** the Devpost form isn't filled in yet.

**11. Billing.** Forge bills above a free monthly allowance, and judges' use counts towards your app's. The one to watch is Forge SQL: 100,000 requests and 1 hour of compute a month are free; open agent panels poll, and the hourly jobs run on every installed site. In the console, open the Developer Space's **Settings**: look at the usage, and decide whether to add a payment method. What happens without one above the allowance is on Atlassian's billing page (at the end); read it before 5 January.

## E. Install it on a fresh site

**12. Use a site with no development install.** Run `docs/FRESH-SITE-TEST.md` there. Don't install production on the development demo site: every workflow rule, page and agent would appear twice.

- `forge site provision` won't give you a second site: there is one demo site per developer, and it returns the one you have. Don't deactivate that one to get another; it holds all the test history.
- Create a normal cloud developer site at https://go.atlassian.com/cloud-dev, signed in as a person who will be its organisation admin. It allows 1 Jira Service Management agent, which is exactly a judge's position. Check that it has Rovo; if not, journey 3 needs another site.

**13. Install from the link, not from the command line,** because that is what a judge does. Choose the site and Jira, read the permissions, accept.
*Expected:* it installs. The installer must be an **organisation admin**, because of the two Teamwork Graph scopes.

**14. Wait for the database (C38).** A new install makes 37 schema changes (v001 to v012). Forge allows 25 a minute, so the app waits and retries for up to 3 minutes.
1. Open the setup page (`docs/JUDGES.md`, part B). *Expected:* **Database: Upgrade pending** at first.
2. Select **Refresh** every 30 seconds. *Expected:* **Database: Up to date** within about 3 minutes.
3. Still pending after 5 minutes: select **Run upgrade now**, wait a minute, **Refresh**. It runs the same job again and is safe to repeat. An hourly job does the same without you.

Until it is up to date, the panel says "Database upgrade pending" and nothing can be verified.

## F. Check after the install

| Check | Expected |
| --- | --- |
| Setup page, **Status** | **Database: Up to date**, **Code key: Set** |
| The app's name in Connected apps | No "(DEVELOPMENT)" |
| Setup page, top to bottom | No "Diagnostics (development only)" section |
| Agent panel, bottom | No diagnostics |
| **Demo scenarios**, **Demo history** | Both there, and both work |
| Dashboard, Ledger, **Verify chain** | "Ledger intact: ..." and "when this installation began" |
| Developer console, **Logs**, production | Lines for this site; no names, emails, account ids or numbers |

**Keep production still from submission to 3 February 2027.** A minor deploy reaches every judge's site by itself, at once. A change of scope or permission is a major version, which each judge would have to approve. If you must fix something: development first, then `npm run build:ledger-export`, then production. If the fix has a migration, the gate refuses completions on every site until the hourly job has run.

## What differs from development

| | Development | Production |
| --- | --- | --- |
| Name | Ends "(DEVELOPMENT)" | No suffix |
| Setup and export page addresses | Contain the development environment's id | Different addresses. The links inside the app are right in both; a saved bookmark isn't |
| Key | Your development value | Its own value (step 5) |
| Data | Yours | Empty on each new site; nothing is shared between sites or environments |
| P7, P13 and P14 (setup page, Diagnostics) and P11 (agent panel) | Shown to admins | Hidden, and the server refuses too. P14 deletes a check, so this matters. The code asks Forge which environment it is in, and treats "can't tell" as not development |
| Demo scenarios and demo history | Work | **Work the same.** This is on purpose, because judges need them, but any Jira admin of a real customer can also load them. They create four requests and eight customer accounts. Only a Jira admin can; demo checks are marked, never count in live numbers, and **Remove demo data** deletes all but the accounts |
| One person playing several parts | Only on demo requests in the eight invented people's names | The same |
| Logs | `forge logs -e development` | Use the developer console's **Logs**: Atlassian says `forge logs` can't be used for production. A site's admin can switch your access off |
| `forge tunnel` | Works | Not available |
| How long a deploy lives | From 1 Feb 2027, deleted if you don't deploy within a time limit | No limit |
| "DEVELOPMENT BLOCKED" in Manage apps (open item 29) | Seen on 15 Dec; cause not found | Unknown. Look for it in the fresh-site test |

From 5 Jan 2027, a deploy of an app with `rovo:mcp` or `rovo:skill` needs `app.rovo` in the manifest. It is already there.

## Not verified

- No step from 11 on has been run.
- The installation link after the sign-in: the consent screen, and the install by someone outside your organisation.
- C38's wait, on a real site.

## Doc pages relied on (17 Dec)

- Variables: https://developer.atlassian.com/platform/forge/cli-reference/variables-set/
- Environments, the name suffix, logs and tunnel limits: https://developer.atlassian.com/platform/forge/environments-and-versions/
- Deploy and approval: https://developer.atlassian.com/platform/forge/cli-reference/deploy/
- Versions: https://developer.atlassian.com/platform/forge/versions/
- Eligibility: https://developer.atlassian.com/platform/forge/cli-reference/eligibility/ and https://developer.atlassian.com/platform/forge/runs-on-atlassian-apps/
- Sharing and the installation link: https://developer.atlassian.com/platform/forge/distribute-your-apps/
- Organisation admin for the graph scopes: https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/
- Logs in the console: https://developer.atlassian.com/platform/forge/monitor-app-logs/ and https://developer.atlassian.com/platform/forge/access-app-logs/
- Pricing and billing: https://developer.atlassian.com/platform/forge/forge-platform-pricing/ and https://developer.atlassian.com/platform/forge/developer-space/billing-for-developer-spaces/
- Demo sites: https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/
