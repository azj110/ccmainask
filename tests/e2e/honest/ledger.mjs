/* Synthetic care data: one ledger of leads, visits, admissions and bills, invented here.
   Nothing is read from any real extract. The app reads these rows through its own SQL; expected
   figures are counted from the same ledger in plain JS, without the app's code. */

const DAY = 86400000;
export const istToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const shift = (day, days) =>
  new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
const monthsBack = (day, n) => {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 - n, 5));
  return d.toISOString().slice(0, 10);
};

// PBI's CTI group (cohort.ts), one value each side, so a Payor filter has something to split.
export const CTI = "Cash Patient";
export const NON_CTI = "ESI Cash";

export const HITECH_DOCTORS = [
  { raw: "Dr Asha Rao", label: "Dr Asha Rao", dept: "Cardiology" },
  { raw: "Dr Bala Iyer", label: "Dr Bala Iyer", dept: "Cardiology" },
  { raw: "Dr Chitra Sen", label: "Dr Chitra Sen", dept: "Neurology" },
  // Captured under one spelling, shown on page tables under another, as care.doc allows.
  { raw: "Dr D Nair", label: "Dr Dev Nair", dept: "Orthopaedics" },
];
const SLMS = ["Sana Shah", "Tara Mehta"];
const COORDINATORS = ["Geeta", "Hari"];

export function buildLedger(units, today = istToday()) {
  const monthStart = today.slice(0, 8) + "01";
  const leads = [];
  const visits = [];
  const admissions = [];
  const bills = [];
  const docs = [];
  let serial = 1000;
  const lead = (unit, doctor, date, over = {}) => {
    const row = {
      unit: unit.key,
      location: unit.captured,
      doctor: doctor.raw,
      label: doctor.label,
      dept: doctor.dept,
      date,
      uhid: String(++serial),
      name: "Synthetic " + serial,
      advised: 0,
      converted: 0,
      lost: 0,
      reason: null,
      slm: SLMS[serial % 2],
      coordinator: COORDINATORS[serial % 2],
      casemix: serial % 3 === 0 ? "Surgery" : "MM",
      payor: serial % 2 === 0 ? CTI : NON_CTI,
      service: null,
      ct: 0,
      mri: 0,
      pet: 0,
      pharmacy: 0,
      lab: 0,
      challenge: null,
      estimate: null,
      ...over,
    };
    leads.push(row);
    return row;
  };
  // uhids: the patients of the first visits, so a bill can meet its capture (compliance's matched).
  const visit = (unit, doctor, date, n, payor = CTI, uhids = []) => {
    for (let i = 0; i < n; i++)
      visits.push({
        unit: unit.key,
        docUnit: unit.doc,
        unitname: unit.opvisit,
        date,
        uhid: uhids[i] ?? String(500000 + visits.length),
        doctor: doctor.raw,
        label: doctor.label,
        payor: i % 2 === 0 ? payor : NON_CTI,
      });
  };
  const admit = (unit, doctor, date, n) => {
    for (let i = 0; i < n; i++)
      admissions.push({
        unit: unit.key,
        facility: unit.admission,
        date,
        uhid: String(700000 + admissions.length),
        doctor: doctor.raw,
        dept: doctor.dept,
      });
  };
  const bill = (unit, doctor, date, sub, dept, n) => {
    if (!unit.master) return;
    for (let i = 0; i < n; i++)
      bills.push({
        unit: unit.key,
        facility: unit.master,
        date,
        doctor: doctor.raw,
        uhid: String(900000 + bills.length),
        sub,
        dept,
      });
  };
  const open = { advised: 1 };
  const won = { advised: 1, converted: 1 };
  const lostLead = (reason) => ({ advised: 1, lost: 1, reason });

  for (const unit of units) {
    const hitech = unit.key === "hitech";
    const doctors = hitech
      ? HITECH_DOCTORS
      : [
          {
            raw: "Dr " + unit.key + " One",
            label: "Dr " + unit.key + " One",
            dept: "Cardiology",
          },
          {
            raw: "Dr " + unit.key + " Two",
            label: "Dr " + unit.key + " Two",
            dept: "Neurology",
          },
        ];
    for (const d of doctors)
      docs.push({
        unit: unit.doc,
        op: d.raw,
        octa: d.raw,
        bi: d.dept,
        label: d.label,
        dep: d.dept,
      });
    // One excluded label so the unit proves its specialty vocabulary (cohort.ts unitLabelState).
    docs.push({
      unit: unit.doc,
      op: "Dr Tooth",
      octa: "Dr Tooth",
      bi: "Dental",
      label: "Dr Tooth",
      dep: "Dental",
    });
    if (hitech) {
      const [asha, bala, chitra, nair] = HITECH_DOCTORS;
      const svc = (service, flags = {}) => ({ service, ...flags });
      // The window: on the 1st, so it exists on any run date.
      lead(unit, asha, monthStart, {
        ...won,
        ...svc("Angioplasty", { ct: 1, pharmacy: 1 }),
        challenge: null,
      });
      lead(unit, asha, monthStart, {
        ...won,
        ...svc("Angioplasty", { mri: 1 }),
      });
      lead(unit, asha, monthStart, lostLead("Chose another hospital - nearer"));
      lead(unit, asha, monthStart, {
        ...open,
        ...svc("Stent", { ct: 1, lab: 1 }),
        challenge: "Estimate",
        estimate: 50000,
      });
      lead(unit, asha, monthStart, { pharmacy: 1 });
      lead(unit, asha, monthStart, { lab: 1, coordinator: null });
      lead(unit, bala, monthStart, { ...won, ...svc("Stent") });
      lead(unit, bala, monthStart, {
        ...open,
        challenge: "Bed",
        ...svc("Bypass", { pet: 1 }),
      });
      lead(unit, bala, monthStart, {});
      lead(unit, chitra, monthStart, lostLead("Expiration of 90 days"));
      lead(unit, chitra, monthStart, {
        ...open,
        challenge: "Estimate",
        ...svc("Craniotomy", { mri: 1 }),
      });
      lead(unit, chitra, monthStart, { ...open, ...svc("Craniotomy") });
      lead(unit, chitra, monthStart, {});
      lead(unit, nair, monthStart, {
        ...won,
        casemix: "Surgery",
        ...svc("Knee replacement"),
      });
      lead(unit, nair, monthStart, {});
      // Four of Asha's ten bills have her capture on the same patient, date, doctor and department.
      const ashaCaptured = leads
        .filter((l) => l.doctor === asha.raw && l.date === monthStart)
        .slice(0, 4)
        .map((l) => l.uhid);
      visit(unit, asha, monthStart, 10, CTI, ashaCaptured);
      visit(unit, bala, monthStart, 5);
      visit(unit, chitra, monthStart, 8);
      visit(unit, nair, monthStart, 4);
      admit(unit, asha, monthStart, 3);
      admit(unit, bala, monthStart, 1);
      admit(unit, nair, monthStart, 1);
      bill(unit, asha, monthStart, "CT SCAN", "RADIOLOGY", 2);
      bill(unit, asha, monthStart, "MRI", "RADIOLOGY", 1);
      bill(unit, bala, monthStart, "PET CT SCAN", "NUCLEAR", 1);
      bill(unit, asha, monthStart, "OP PHARMACY", "OP PHARMACY-CH", 3);
      bill(unit, asha, monthStart, "LAB", "LABORATORY", 2);
      // Open leads of every age, whatever the date window says.
      for (const [days, doctor, challenge] of [
        [3, asha, "Bed"],
        [9, chitra, "Not marked"],
        [14, asha, "Estimate"],
        [20, bala, "Estimate"],
        [40, chitra, "Bed"],
        [70, nair, null],
        [100, asha, "Bed"],
        [120, chitra, null],
      ])
        lead(unit, doctor, shift(today, -days), { ...open, challenge });
    } else {
      const [one, two] = doctors;
      // League tie: Malakpet has twice Nampally's every count, so the same OP to IP on more admissions.
      const scale = unit.key === "malakpet" ? 2 : 1;
      for (let i = 0; i < scale; i++) {
        lead(unit, one, monthStart, { ...won });
        lead(unit, one, monthStart, { ...open, challenge: "Bed" });
        lead(unit, two, monthStart, {});
        admit(unit, one, monthStart, 1);
      }
      visit(unit, one, monthStart, 6 * scale);
      visit(unit, two, monthStart, 4 * scale);
      bill(unit, one, monthStart, "CT SCAN", "RADIOLOGY", 1);
      bill(unit, one, monthStart, "OP PHARMACY", "OP PHARMACY-CH", 1);
    }
    // Billing lands through today, or every service figure reads as not covered.
    const landed = doctors[0];
    bill(unit, landed, today, "CT SCAN", "RADIOLOGY", 1);
    bill(unit, landed, today, "OP PHARMACY", "OP PHARMACY-CH", 1);
    bill(unit, landed, today, "LAB", "LABORATORY", 1);
    // Twelve earlier months, thinner, so trends and month-on-month have real points.
    for (let n = 1; n <= 12; n++) {
      const date = monthsBack(today, n);
      for (const d of doctors.slice(0, 2)) {
        lead(unit, d, date, { ...won, ct: 1, service: "Angioplasty" });
        lead(unit, d, date, n % 2 ? lostLead("Other") : {});
        visit(unit, d, date, 3 + (n % 3));
      }
      admit(unit, doctors[0], date, 1);
      bill(unit, doctors[0], date, "CT SCAN", "RADIOLOGY", 1);
      bill(unit, doctors[0], date, "OP PHARMACY", "OP PHARMACY-CH", 1);
      bill(unit, doctors[0], date, "LAB", "LABORATORY", 1);
    }
  }
  return { today, monthStart, leads, visits, admissions, bills, docs };
}

/** Plain counts from the ledger for one unit and window. No app code on this path. */
export function expected(
  ledger,
  unitKey,
  { from, to, doctor, dept, slm } = {},
) {
  from ??= ledger.monthStart;
  to ??= ledger.today;
  const mine = (r) =>
    r.unit === unitKey &&
    (!doctor || r.label === doctor) &&
    (!dept || r.dept === dept) &&
    (!slm || r.slm === slm);
  const age = (r) => (Date.parse(ledger.today) - Date.parse(r.date)) / DAY;
  const inWindow = (r) => r.date >= from && r.date <= to;
  const leads = ledger.leads.filter(mine);
  const inWin = leads.filter(inWindow);
  const openLeads = leads.filter((r) => r.advised && !r.converted && !r.lost);
  const pipeline = openLeads.filter((r) => age(r) < 90);
  const band = (lo, hi) => pipeline.filter((r) => age(r) >= lo && age(r) <= hi);
  const visitDoctors = doctor
    ? new Set(
        ledger.visits.filter((v) => v.label === doctor).map((v) => v.doctor),
      )
    : null;
  const billed = ledger.visits.filter(
    (v) =>
      v.unit === unitKey &&
      inWindow(v) &&
      (!visitDoctors || visitDoctors.has(v.doctor)) &&
      (!dept || ledger.docs.some((d) => d.op === v.doctor && d.dep === dept)),
  );
  // Compliance's numerator (owner decision 2026-12-01): billed rows with a capture on the same unit,
  // patient, date, doctor (care.doc op -> octa) and department (octa_dep). Never above billed.
  const octaOf = (v) =>
    ledger.docs.find((d) => d.unit === v.docUnit && d.op === v.doctor);
  const matched = billed.filter((v) => {
    const doc = octaOf(v);
    return (
      doc &&
      ledger.leads.some(
        (l) =>
          l.unit === v.unit &&
          l.uhid === v.uhid &&
          l.date === v.date &&
          l.doctor === doc.octa &&
          l.dept === doc.dep,
      )
    );
  }).length;
  return {
    billed: billed.length,
    matched,
    captured: inWin.length,
    advised: inWin.filter((r) => r.advised).length,
    converted: inWin.filter((r) => r.advised && r.converted).length,
    lost: inWin.filter((r) => r.lost).length,
    pipeline: pipeline.length,
    olderOpen: openLeads.length - pipeline.length,
    stale: pipeline.filter((r) => age(r) >= 14).length,
    age0to14: band(0, 14).length,
    age15to30: band(15, 30).length,
    age31to60: band(31, 60).length,
    age61to89: band(61, 89).length,
    uhids: {
      captured: inWin.map((r) => r.uhid),
      advised: inWin.filter((r) => r.advised).map((r) => r.uhid),
      admitted: inWin
        .filter((r) => r.advised && r.converted)
        .map((r) => r.uhid),
      lost: inWin.filter((r) => r.lost).map((r) => r.uhid),
      pipeline: pipeline.map((r) => r.uhid),
      olderOpen: openLeads.filter((r) => age(r) >= 90).map((r) => r.uhid),
    },
  };
}
