import { createHash, createHmac } from "node:crypto";
import type { DataFilter, MetricsPart, PeriodRead } from "./engine.js";
import type { SectionOptions, SectionPage } from "./sections.js";

/**
 * A page read that ran out of its 12 seconds hands the same read to the backfill function, which has
 * two minutes a read (review 2026-12-03: after a load, a hospital's past month stayed "Not available"
 * all afternoon). What it reads lands in the figure cache under the same keys, so the page's next ask
 * is answered from there. The page keeps its loader up and asks again until then (runtime.js).
 */
export type BackfillTask = {
  filter: DataFilter;
  metrics?: { periods: PeriodRead; part?: MetricsPart };
  section?: SectionPage;
  /** The page's own options, so the statements match; its saved inputs are read again there. */
  options?: Omit<SectionOptions, "inputs">;
};

/** One hand-over per read per instance in this time: the page asks again every few seconds. */
const AGAIN_MS = 90_000;
const SEND_WAIT_MS = 1500;
const recent = new Map<string, number>();

/** Signed with the function's own credentials (SigV4), so no Lambda client library is needed. */
function signedInvoke(
  functionName: string,
  body: string,
  env: NodeJS.ProcessEnv,
  now: Date,
) {
  const region = env.AWS_REGION ?? "ap-south-1";
  const host = `lambda.${region}.amazonaws.com`;
  const path = `/2015-03-31/functions/${encodeURIComponent(functionName)}/invocations`;
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host,
    "x-amz-date": amzDate,
    "x-amz-invocation-type": "Event",
    ...(env.AWS_SESSION_TOKEN
      ? { "x-amz-security-token": env.AWS_SESSION_TOKEN }
      : {}),
  };
  const names = Object.keys(headers).sort();
  const canonical = [
    "POST",
    path,
    "",
    ...names.map((n) => `${n}:${headers[n]}`),
    "",
    names.join(";"),
    sha(body),
  ].join("\n");
  const scope = `${day}/${region}/lambda/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha(canonical)].join(
    "\n",
  );
  const hmac = (key: string | Buffer, s: string) =>
    createHmac("sha256", key).update(s).digest();
  const key = ["lambda", "aws4_request"].reduce(
    (k, part) => hmac(k, part),
    hmac(hmac(`AWS4${env.AWS_SECRET_ACCESS_KEY ?? ""}`, day), region),
  );
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  // fetch sets Host itself.
  const sent = Object.fromEntries(
    Object.entries(headers).filter(([name]) => name !== "host"),
  );
  return {
    url: `https://${host}${path}`,
    headers: {
      ...sent,
      authorization: `AWS4-HMAC-SHA256 Credential=${env.AWS_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
    },
  };
}

export const backfillDeps = {
  env: process.env,
  send: (url: string, init: RequestInit) => fetch(url, init),
  now: () => new Date(),
};

/** Never throws and never holds the page for long: a failed hand-over only means no backfill. */
export async function requestBackfill(task: BackfillTask): Promise<void> {
  const { env } = backfillDeps;
  const functionName = env.OCTA_BACKFILL_FUNCTION;
  if (!functionName || !env.AWS_ACCESS_KEY_ID) return;
  const body = JSON.stringify({ octaScheduled: true, job: "backfill", task });
  const at = Date.now();
  if ((recent.get(body) ?? 0) > at - AGAIN_MS) return;
  recent.set(body, at);
  if (recent.size > 200)
    for (const [k, t] of recent) if (t <= at - AGAIN_MS) recent.delete(k);
  try {
    const { url, headers } = signedInvoke(
      functionName,
      body,
      env,
      backfillDeps.now(),
    );
    const res = await backfillDeps.send(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(SEND_WAIT_MS),
    });
    if (res.status !== 202) throw new Error(`status ${res.status}`);
    console.log(
      JSON.stringify({
        event: "octa_backfill_requested",
        section: task.section ?? null,
        part: task.metrics?.part ?? null,
        units: task.filter.unitKeys,
        from: task.filter.from,
        to: task.filter.to,
      }),
    );
  } catch (error) {
    recent.delete(body);
    console.error(
      JSON.stringify({
        event: "octa_backfill_request_failed",
        message: String((error as Error)?.message ?? error).slice(0, 160),
      }),
    );
  }
}
