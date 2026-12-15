/**
 * The UAT patient channel (lane am-wa-push). OCTA's patient integration does not exist yet, so for testing,
 * patient messages can go through our own Meta connector, but only to test patients: the setting
 * `whatsapp.test_patients` maps a test patient ID to an active Command Center user (a staff or test user)
 * whose own number receives the message. Every other patient ID is refused with `not_a_test_patient`, and a
 * real patient's number is never read from anywhere: the only numbers used are users' own, through the
 * platform's send path (switch, opt-out, hourly budget, send-once keys).
 *
 * Logs and results carry statuses and reason codes only: no patient ID, number or content.
 */
import type {
  SendOutcome,
  SendRequest,
  TemplateVersion,
  TextSendRequest,
} from "../../octa/whatsapp/types.js";
import type {
  PatientChannel,
  PatientSendOutcome,
  PatientSendRequest,
} from "./journey-send.js";

export type TestPatientMap = readonly { patientId: string; userId: string }[];

export interface TestPatientDeps {
  /** The current test-patient map (read per send, so a settings change applies at once). */
  mapping: () => Promise<TestPatientMap>;
  /** The platform's template send path (waHooks.send). */
  sendTemplate: (r: SendRequest) => Promise<SendOutcome>;
  /** The platform's free-text send path (waHooks.sendText). */
  sendText: (r: TextSendRequest) => Promise<SendOutcome>;
  /** The sendable template version with this Meta name, or null. */
  templateByName: (metaName: string) => Promise<TemplateVersion | null>;
}

/** Why a test patient message was sent: the platform's delivery log and audit show it as such. */
export const TEST_PATIENT_REASON = {
  kind: "trigger",
  triggerId: "patient-test",
  version: 1,
} as const;

const outcomeOf = (o: SendOutcome): PatientSendOutcome =>
  o.status === "sent"
    ? { status: "sent", messageId: o.messageId }
    : o.status === "uncertain"
      ? { status: "uncertain" }
      : {
          status: o.status === "failed" ? "failed" : "refused",
          reasonCode: o.reasonCode,
        };

/** The test user a patient ID stands for, or null when it is not a test patient. */
export async function testUserFor(
  mapping: () => Promise<TestPatientMap>,
  patientId: string,
): Promise<string | null> {
  return (
    (await mapping()).find((m) => m.patientId === patientId)?.userId ?? null
  );
}

export function testPatientChannel(d: TestPatientDeps): PatientChannel {
  return async (r: PatientSendRequest): Promise<PatientSendOutcome> => {
    const userId = await testUserFor(d.mapping, r.patientId);
    if (!userId) return { status: "refused", reasonCode: "not_a_test_patient" };
    const c = r.content;
    if (c.template) {
      const t = await d.templateByName(c.template.name);
      if (!t) return { status: "refused", reasonCode: "template_not_sendable" };
      if (c.template.params.length !== t.fields.length)
        return { status: "refused", reasonCode: "template_values_mismatch" };
      return outcomeOf(
        await d.sendTemplate({
          userId,
          templateId: t.templateId,
          values: Object.fromEntries(
            t.fields.map((f, i) => [f, c.template!.params[i]!]),
          ),
          reason: TEST_PATIENT_REASON,
          requestKey: r.requestKey,
          ...(c.buttons?.length &&
          t.buttons.some((b) => b.type === "quick_reply")
            ? {
                quickReplyPayloads: c.buttons
                  .slice(
                    0,
                    t.buttons.filter((b) => b.type === "quick_reply").length,
                  )
                  .map((b) => b.id),
              }
            : {}),
        }),
      );
    }
    if (!c.text) return { status: "refused", reasonCode: "nothing_to_send" };
    return outcomeOf(
      await d.sendText({
        userId,
        body: c.text,
        ...(c.buttons?.length
          ? { buttons: c.buttons.map((b) => ({ id: b.id, title: b.label })) }
          : {}),
        reason: TEST_PATIENT_REASON,
        requestKey: r.requestKey,
      }),
    );
  };
}

/**
 * The channel production uses: the test channel while the test-patient map has entries, otherwise the
 * existing channel (OCTA's, not connected yet). Decided per send.
 */
export function chooseChannel(
  mapping: () => Promise<TestPatientMap>,
  test: PatientChannel,
  otherwise: PatientChannel,
): PatientChannel {
  return async (r) => ((await mapping()).length ? test(r) : otherwise(r));
}
