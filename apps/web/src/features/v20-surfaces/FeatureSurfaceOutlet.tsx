import type { ShellUrlState } from "../../shell/types.js";
import { AdvisedSurface } from "./routes/AdvisedSurface.js";
import { ComplianceSurface } from "./routes/ComplianceSurface.js";
import { ConversionSurface } from "./routes/ConversionSurface.js";
import { PipelineSurface } from "./routes/PipelineSurface.js";
import { ReportsSurface } from "./routes/ReportsSurface.js";
import { SettingsSurface } from "./routes/SettingsSurface.js";
import { SlmSurface } from "./routes/SlmSurface.js";

type FeatureSurfaceOutletProps = {
  state: ShellUrlState;
};

export function FeatureSurfaceOutlet({ state }: FeatureSurfaceOutletProps) {
  switch (state.view) {
    case "compliance":
      return <ComplianceSurface state={state} />;
    case "conversion":
      return <ConversionSurface state={state} />;
    case "advised":
      return <AdvisedSurface state={state} />;
    case "pipeline":
      return <PipelineSurface state={state} />;
    case "slm":
      return <SlmSurface state={state} />;
    case "reports":
      return <ReportsSurface state={state} />;
    case "settings":
      return <SettingsSurface state={state} />;
    default:
      return null;
  }
}
