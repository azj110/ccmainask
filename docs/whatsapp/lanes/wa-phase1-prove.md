# Lane wa-phase1-prove (Wave 3)

**Stories:** W0–W3 end to end. **Depends on:** wa-connector, wa-templates, wa-recipients.

## Build

- `apps/api/test/wa-e2e.test.ts`: maker drafts → another admin approves → fake Meta approves by webhook → a user opts in → admin test-sends to self → statuses arrive by webhook → delivery log shows the trail; STOP opts out and the next send is refused.
- `docs/whatsapp/DEPLOY.md`: exactly what the owner sets up (SSM parameter shape, IAM read on it for the REST Lambda, the webhook route through CloudFront, registering the webhook URL and fields in the Meta app, the master switch) and how to check each.

## Done when

The end-to-end test passes, all gates match baseline, the security review says SAFE TO REVIEW.
