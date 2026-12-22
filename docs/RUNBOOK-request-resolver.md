# A safe Request Resolver runbook for sensitive requests

Atlassian's runbook resets at step 3. Ours asks Countersign first.

Countersign holds the request, not the account. Atlassian's [sample password runbook](https://support.atlassian.com/jira-service-management-cloud/docs/sample-runbook-password-reset/) resets the password in the identity provider at step 3 and moves the request to Resolved at step 6. A gate on Resolve is asked only at step 6, after the reset. In this runbook the only sensitive step is a gated status change, so nothing is reset until Countersign has verified the requester.

**Status:** written from Atlassian's documentation. It has not been run on a site that has Request Resolver.

## Before you use it

1. Countersign holds the request, not the account. Let an Automation rule do the reset, the access grant or the bank change, after the gated transition.
2. Don't connect Okta, Microsoft Entra or IdentityNow to Request Resolver in this space, or it can act before the gate is asked.
3. In the workflow, add the statuses "Execute reset" and "Reset done". Put the **Countersign verified gate** on every transition into "Execute reset", and keep it on every other transition into a Done status. Leave the gate off one transition only: "Execute reset" to "Reset done". A request can't be in "Execute reset" without passing the gate, and an override is used up by that first step, so a gate there would stop the rule after the reset has run. If your site keeps a gate there, an overridden request needs a second override for it.
4. Only the Automation rule should move a request to "Reset done". Restrict that transition to the Automation account.
5. Turn off customer transitions, approval steps and development triggers on the gated transitions: Jira doesn't ask the gate for those.
6. Switch Countersign to **Enforce**. In Monitor nothing is blocked, so this runbook would go straight to the reset.

## The Automation rule

The Automation rule: when a request moves to "Execute reset", call your identity provider, then move the request to "Reset done".

The call to the identity provider belongs to your Automation rule, with your own credentials. Countersign never makes it and never sees them.

## The runbook

Copy these steps into the knowledge base page Request Resolver uses:

- **Step 1.** Change the status to "Execute reset".
- **Step 2.** If the status can't be changed, stop. The requester isn't verified yet. Tag the assignee, or the support team if you are the assignee, and wait. Don't reset anything another way.
- **Step 3.** Wait until the status is "Reset done". An Automation rule does the reset and sets that status.
- **Step 4.** Post this comment: "Your reset is done. Reply here if you didn't ask for it." Then change the status to "Waiting for customer".

Step 2 names the support team because Request Resolver assigns the request to itself in autonomous mode, and tagging itself would reach nobody.

## What this doesn't do

- It can't stop someone, or another tool, with their own access to the identity provider.
- Request Resolver reads the runbook as instructions. The gate enforces step 1 whatever it decides, but only the missing identity tool stops it from resetting some other way.
