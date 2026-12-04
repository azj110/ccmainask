// The older tests' synthetic data predates every unit's go-live (2024-2025 dates); they check the rules
// they were written for. test/octa-reported-rules.test.ts turns the Power BI rules on and checks them.
import { reportedRules } from "../src/octa/data/reported-rules.js";
reportedRules.on = false;
