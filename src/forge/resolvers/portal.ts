// Portal panel resolver. Separate from the agent resolver, so a customer can never invoke an
// agent action. The viewer is context.accountId; the request is context.extension.request.
// The resolver never branches on accountType (D3).
//
// One panel serves two kinds of confirmation request, told apart by the stored factor's type:
// the owner check (confirm, getNewCode, deny) and the manager approval (approve, reject). Each
// action refuses the other kind (step 4, 5.4).
//
// A request with no factor gets the neutral "no active check" view, and every action refuses it.
// That covers the requests the removed probe P8 raised: they still carry the display property.
import Resolver from '@forge/resolver';
import { approveAsApprover, getApprovalView, rejectAsApprover } from '../approval';
import type { ActionResponse, ApprovePayload, CodeResponse, OwnerViewResponse } from '../contracts';
import { portalRequestKeyFromContext, viewerFromContext } from '../context';
import { confirmAsOwner, denyAsOwner, getOwnerView, newCodeAsOwner } from '../ownerCheck';
import { UPGRADE_PENDING_PORTAL_TEXT } from '../../core/panelView';
import { isUpgradePending } from '../schema';
import { describeError } from '../sql/db';

const resolver = new Resolver();

const GENERIC = "Countersign couldn't load this check. Reload the page, or contact the help desk.";

/**
 * What a customer sees when a handler throws. During a database upgrade it says so, with no
 * admin instructions (fix 2); otherwise the generic text. The detail goes to the logs only.
 */
export async function portalFailure(name: string, error: unknown): Promise<{ error: string }> {
  if (await isUpgradePending(error)) {
    console.warn(`${name} failed: database upgrade pending: ${describeError(error)}`);
    return { error: UPGRADE_PENDING_PORTAL_TEXT };
  }
  console.error(`${name} failed: ${describeError(error)}`);
  return { error: GENERIC };
}

resolver.define<unknown, OwnerViewResponse>('getOwnerView', async ({ context }) => {
  try {
    const key = portalRequestKeyFromContext(context);
    const viewer = viewerFromContext(context);
    const approval = await getApprovalView(key, viewer);
    if (approval) return approval;
    return await getOwnerView(key, viewer);
  } catch (error) {
    return portalFailure('getOwnerView', error);
  }
});

resolver.define<unknown, CodeResponse>('confirm', async ({ context }) => {
  try {
    return await confirmAsOwner(portalRequestKeyFromContext(context), viewerFromContext(context));
  } catch (error) {
    return portalFailure('confirm', error);
  }
});

resolver.define<unknown, CodeResponse>('getNewCode', async ({ context }) => {
  try {
    return await newCodeAsOwner(portalRequestKeyFromContext(context), viewerFromContext(context));
  } catch (error) {
    return portalFailure('getNewCode', error);
  }
});

resolver.define<unknown, ActionResponse>('deny', async ({ context }) => {
  try {
    return await denyAsOwner(portalRequestKeyFromContext(context), viewerFromContext(context));
  } catch (error) {
    return portalFailure('deny', error);
  }
});

resolver.define<ApprovePayload, ActionResponse>('approve', async ({ payload, context }) => {
  try {
    return await approveAsApprover(
      portalRequestKeyFromContext(context),
      viewerFromContext(context),
      payload,
    );
  } catch (error) {
    return portalFailure('approve', error);
  }
});

resolver.define<unknown, ActionResponse>('reject', async ({ context }) => {
  try {
    return await rejectAsApprover(portalRequestKeyFromContext(context), viewerFromContext(context));
  } catch (error) {
    return portalFailure('reject', error);
  }
});

export const portalPanelHandler = resolver.getDefinitions();
