import { readFileSync } from "node:fs";

const template = readFileSync(
  new URL("./first-url-admission.mjs", import.meta.url),
  "utf8",
);

// The ARN is bound to the JS 2.0 Function by CDK; cf.kvs() uses that association.
export function firstUrlSource(hostname, kvsArn) {
  if (
    typeof hostname !== "string" ||
    hostname.length > 253 ||
    hostname !== hostname.toLowerCase() ||
    !/^(?=.{1,63}\.)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(
      hostname,
    ) ||
    /\.(?:example|test|invalid|localhost)$/.test(hostname) ||
    hostname.endsWith(".cloudfront.net")
  )
    throw new Error("approved literal canonical hostname required");
  if (
    typeof kvsArn !== "string" ||
    !/^arn:aws:cloudfront::[0-9]{12}:key-value-store\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      kvsArn,
    )
  )
    throw new Error("CloudFront KeyValueStore ARN required");
  return template.replace("__FIRST_URL_CANONICAL_HOST__", hostname);
}
