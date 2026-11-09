/**
 * The AWS account this deployment runs in. Lambda sets AWS_ACCOUNT_ID from the stack, so a copy of the
 * app in another account reads its own SSM parameters and tables. Without a valid value (local runs,
 * tests) it stays the original UAT account, so existing behaviour is unchanged.
 */
export const ORIGINAL_ACCOUNT = "417675911859";
const configured = process.env.AWS_ACCOUNT_ID;
export const DEPLOY_ACCOUNT =
  configured && /^\d{12}$/.test(configured) ? configured : ORIGINAL_ACCOUNT;
