import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import prettier from "prettier";
import {
  FirstUrlEdgeStack,
  FirstUrlStack,
} from "../src/stacks/first-url-stack.js";

// Synthetic offline fixture; these ARNs and artifact coordinates must never be deployed.
const id = "00000000-0000-4000-8000-000000000000";
const app = new App();
const site = new FirstUrlStack(
  app,
  "OfflineSite",
  {
    hostname: "commandcenter.aretehealth.tech",
    viewerCertificateArn: `arn:aws:acm:us-east-1:417675911859:certificate/${id}`,
    albCertificateArn: `arn:aws:acm:ap-south-1:417675911859:certificate/${id}`,
    runtimeRoleArn: "arn:aws:iam::417675911859:role/fixture-first-url-runtime",
    artifactBucket: "fixture-artifact-bucket",
    artifactKey: "first-url/fixture.zip",
    artifactVersion: "fixture-version",
    artifactSha256: "a".repeat(64),
    webBucketName: "fixture-web-assets-bucket",
    webAclArn: `arn:aws:wafv2:us-east-1:417675911859:global/webacl/fixture/${id}`,
  },
  { env: { account: "417675911859", region: "ap-south-1" } },
);
const edge = new FirstUrlEdgeStack(app, "OfflineEdge", {
  env: { account: "417675911859", region: "us-east-1" },
});
const dir = "verification/first-url-infra";
mkdirSync(dir, { recursive: true });
for (const [name, stack] of [
  ["site", site],
  ["edge", edge],
] as const) {
  const text = await prettier.format(
    JSON.stringify(Template.fromStack(stack).toJSON()),
    { parser: "json" },
  );
  writeFileSync(`${dir}/${name}.fixture.template.json`, text);
  const inventory = Object.entries(
    JSON.parse(text).Resources as Record<string, { Type: string }>,
  ).map(([logicalId, resource]) => ({ logicalId, type: resource.Type }));
  const sha256 = createHash("sha256").update(text).digest("hex");
  writeFileSync(
    `${dir}/${name}.fixture.inventory.json`,
    JSON.stringify({ sha256, resources: inventory }, null, 2) + "\n",
  );
  console.log(`${name}: ${inventory.length} resources, sha256 ${sha256}`);
}
