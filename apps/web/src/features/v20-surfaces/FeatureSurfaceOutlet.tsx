import { useState } from "react";
import type { ShellUrlState } from "../../shell/types.js";
import { AdvisedSurface } from "./routes/AdvisedSurface.js";
import { ComplianceSurface } from "./routes/ComplianceSurface.js";
import { ConversionSurface } from "./routes/ConversionSurface.js";
import type { GovernedScope } from "@aster/contracts";
import { PipelineSurface } from "./routes/PipelineSurface.js";
import { ReportsSurface } from "./routes/ReportsSurface.js";
import { SettingsSurface } from "./routes/SettingsSurface.js";
import { SlmSurface } from "./routes/SlmSurface.js";

type FeatureSurfaceOutletProps = {
  state: ShellUrlState;
  nonclinical?: boolean;
  serviceWindowScope?: GovernedScope | null;
  petEnabled?: boolean;
  onSessionExpired?: () => void;
  onPetCapabilitySaved?: () => void;
  savedViewScope?: GovernedScope | null;
  ownerUserId?: string | null;
  onStateChange?: (patch: Partial<ShellUrlState>) => void;
};

function ConversionModeBoundary(props: FeatureSurfaceOutletProps) {
  const [mode, setMode] = useState<"pit" | "trend">("pit");
  return (
    <ConversionSurface
      key={JSON.stringify([props.savedViewScope, props.ownerUserId])}
      state={props.state}
      mode={mode}
      onModeChange={setMode}
      petEnabled={props.petEnabled}
      savedViewScope={props.savedViewScope}
      ownerUserId={props.ownerUserId}
      onStateChange={props.onStateChange}
      onSessionExpired={props.onSessionExpired}
    />
  );
}

export function FeatureSurfaceOutlet({
  state,
  nonclinical = false,
  serviceWindowScope,
  petEnabled = false,
  onSessionExpired,
  onPetCapabilitySaved,
  savedViewScope,
  ownerUserId,
  onStateChange,
}: FeatureSurfaceOutletProps) {
  switch (state.view) {
    case "compliance":
      return <ComplianceSurface state={state} />;
    case "conversion":
      return (
        <ConversionModeBoundary
          state={state}
          petEnabled={petEnabled}
          savedViewScope={savedViewScope}
          ownerUserId={ownerUserId}
          onStateChange={onStateChange}
          onSessionExpired={onSessionExpired}
        />
      );
    case "advised":
      return <AdvisedSurface state={state} petEnabled={petEnabled} />;
    case "pipeline":
      return <PipelineSurface state={state} />;
    case "slm":
      return <SlmSurface state={state} />;
    case "reports":
      return <ReportsSurface state={state} />;
    case "settings":
      return (
        <SettingsSurface
          state={state}
          nonclinical={nonclinical}
          serviceWindowScope={serviceWindowScope}
          onSessionExpired={onSessionExpired}
          onPetCapabilitySaved={onPetCapabilitySaved}
        />
      );
    default:
      return null;
  }
}
