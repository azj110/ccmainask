/**
 * The AWS account this deployment runs in. Lambda sets AWS_ACCOUNT_ID from the stack, so a copy of the
 * app in another account reads its own SSM parameters and tables. Without a valid value (local runs,
 * tests) it stays the original UAT account, so existing behaviour is unchanged.
 */
export const ORIGINAL_ACCOUNT = "417675911859";
const configured = process.env.AWS_ACCOUNT_ID;
export const DEPLOY_ACCOUNT =
  configured && /^\d{12}$/.test(configured) ? configured : ORIGINAL_ACCOUNT;

/**
 * A second copy in the same account sets ASTER_DEPLOY_SUFFIX (for example "ayush"), which renames
 * its tables and its own SSM parameters so it never reads or writes the original's. Unset means the
 * original names. A malformed value stops the runtime instead of falling back to the original's data.
 */
const suffix = process.env.ASTER_DEPLOY_SUFFIX;
if (suffix !== undefined && !/^[a-z0-9]{1,16}$/.test(suffix))
  throw new Error(
    "ASTER_DEPLOY_SUFFIX must be 1-16 lowercase letters or digits",
  );
export const DEPLOY_SUFFIX = suffix ? `-${suffix}` : "";
/** Path of this copy's own REST parameters (admission digests, session secret). */
export const REST_PARAMETER_PATH = `/aster/stage1/nonclinical/rest${DEPLOY_SUFFIX}`;
