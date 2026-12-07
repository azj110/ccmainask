/**
 * Production send paths for Claude's push tools (lane am-wa-push). Loaded only when a push tool is first used.
 *
 * - Staff: am-staff-wa's messenger on the platform table, and its reply window.
 * - Patients: am-optout-audience's patient sender over the production patient channel (the UAT test channel
 *   while `whatsapp.test_patients` has entries, else OCTA's, which is not connected yet); the reply window is
 *   the test user's own window for a test patient, else the patient's latest reply in any journey.
 */
import type { ToolsDeps } from "../tools/deps.js";
import { istDay } from "../settings/calendar.js";
import { JourneyStore } from "../journeys/engine/store.js";
import { ENGINE_KEYS } from "../journeys/engine/settings-defs.js";
import { journeyNumber } from "../journeys/settings-defs.js";
import { patientHash } from "../journeys/optout.js";
import {
  productionPatientChannel,
  sendableByName,
  senderFor,
  testPatientMap,
} from "../journeys/engine/runtime.js";
import { testUserFor } from "../journeys/uat-channel.js";
import { productionStaffWhatsApp, staffTemplateFor } from "./staff-runtime.js";
import { STAFF_WA_KEYS, staffNumber } from "./staff-settings.js";
import type { PushDeps } from "./push-tools.js";

export function productionPush(d: ToolsDeps): PushDeps {
  const wa = productionStaffWhatsApp();
  const { sender, register } = senderFor(d, productionPatientChannel(d));
  const mapping = testPatientMap(d);
  const journeys = new JourneyStore(d.db, d.table);
  const day = () => istDay(d.now());

  const staffWindow = async (userId: string) => {
    const last = await wa.store.lastInbound(userId);
    const hours = await staffNumber(
      d.settings,
      STAFF_WA_KEYS.windowHours,
      day(),
    );
    return !!last && d.now().getTime() - Date.parse(last) < hours * 3_600_000;
  };

  return {
    staff: {
      send: wa.messenger,
      windowOpen: staffWindow,
      template: async (t) => {
        const v = await staffTemplateFor(t);
        return v ? { fields: v.fields.length } : null;
      },
    },
    patients: {
      send: (m) => sender.send(m),
      isOptedOut: (id) => register.isOptedOut(id),
      async windowOpen(patientId) {
        if ((await mapping()).length) {
          const userId = await testUserFor(mapping, patientId);
          return userId ? staffWindow(userId) : false;
        }
        const hours = await journeyNumber(
          d.settings,
          ENGINE_KEYS.replyWindowHours,
          day(),
        );
        const ref = patientHash(patientId);
        for (const journeyId of await journeys.journeysOf(ref)) {
          const e = await journeys.enrolment(journeyId, ref);
          if (
            e?.lastInboundAt &&
            d.now().getTime() - Date.parse(e.lastInboundAt) < hours * 3_600_000
          )
            return true;
        }
        return false;
      },
      template: async (name) => {
        const v = await sendableByName(name);
        return v ? { fields: v.fields.length } : null;
      },
      async route(patientId) {
        if (!(await mapping()).length) return { channel: "octa" };
        return {
          channel: "test",
          testUserId: await testUserFor(mapping, patientId),
        };
      },
    },
  };
}
