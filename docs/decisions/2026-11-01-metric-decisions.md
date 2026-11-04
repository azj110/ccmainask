# Metric Decisions — Nov 1 2026 (Shubham, chat; answers to spec open decisions)

Spec: `docs/product_truth/metric_spec.md` / `.csv` (35 READY / 20 NEEDS-DECISION / 1 NO-SOURCE before these answers).

1. **Lost rule:** source wins — 60-day "Expiration of 60 days" counts as Lost, shown in its own **aged-out bucket** beside hospital lost reasons (matches Purnika Q8).
2. **COPC:** merged into Banjara for conversion metrics; separate unit for OPD volume.
3. **CTI payor:** Cash / TPA / Insurance = CTI; everything else = Non-CTI.
4. **Revenue:** match Power BI — converted-lead revenue (Hitech Mar 2026 = Rs 1,679 L).
5. **OPP:** care.opp feed stopped 2026-01-29 -> re-derive OPP conversion from care.master billing for OPP service IDs (docs/product_truth/care_service_opp.csv).
6. **PET/CT/MRI:** match Power BI exactly — HIS bill rows / OPD billed.
7. **Pharmacy & Lab:** approved — OP visits with an OP-pharmacy/lab bill within the service window / OP visits; departments OP PHARMACY-CH/-CHOPC and LABORATORY.
8. **Medical/Surgical:** Surgery + DC = Surgical, MM = Medical, OPP excluded; lead-based metrics only. PROVISIONAL — to confirm with Purnika.
9. **OP->IP headline:** match Power BI exclusions (DIALYSIS, OPP, 11 departments Anaesthesiology..Emergency, ER-only).
10. **Missing feeds:** re-checked 2026-11-01 — care.master has 10 units, **no Raipur** under any facility name; ER footfall (care.erfootfall/\_new) is Hitech + Nampally only. -> show "Source not available for this unit"; never zero.

Clusters: see 2026-11-01-owner-decisions.md (Hyderabad / Andhra Pradesh / Odisha / Central).
