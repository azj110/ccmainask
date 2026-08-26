import { useCallback, useEffect, useState } from "react";
import { SHELL_AUTHORITY } from "./shell/authority.js";
import { AppShell } from "./shell/AppShell.js";
import type {
  ShellHistoryState,
  ShellUrlState,
  ShellView,
} from "./shell/types.js";
import {
  createDoctorDrillState,
  DEFAULT_HISTORY_STATE,
  DEFAULT_SHELL_STATE,
  normalizeShellState,
  parseShellUrlState,
  readHistoryState,
  toUrl,
} from "./shell/url-state.js";

type ShellLocation = {
  historyState: ShellHistoryState;
  shellState: ShellUrlState;
};

function readLocationState(): ShellLocation {
  if (typeof window === "undefined") {
    return {
      historyState: DEFAULT_HISTORY_STATE,
      shellState: DEFAULT_SHELL_STATE,
    };
  }

  return {
    historyState: readHistoryState(window.history.state),
    shellState: parseShellUrlState(
      new URLSearchParams(window.location.search),
      SHELL_AUTHORITY,
    ),
  };
}

export function App() {
  const [locationState, setLocationState] = useState<ShellLocation>(() =>
    readLocationState(),
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    typeof window !== "undefined",
  );

  const commitShellState = useCallback(
    (
      nextState: ShellUrlState,
      nextHistoryState: ShellHistoryState,
      mode: "push" | "replace",
    ) => {
      const normalizedState = normalizeShellState(nextState, SHELL_AUTHORITY);

      if (typeof window !== "undefined") {
        const commit =
          mode === "replace"
            ? window.history.replaceState.bind(window.history)
            : window.history.pushState.bind(window.history);
        commit(nextHistoryState, "", toUrl(normalizedState));
      }

      setLocationState({
        historyState: nextHistoryState,
        shellState: normalizedState,
      });
      setIsLoading(false);
    },
    [],
  );

  const syncFromLocation = useCallback(() => {
    setLocationState(readLocationState());
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const current = readLocationState();
    const currentUrl = toUrl(current.shellState);
    const locationUrl = `${window.location.pathname}${window.location.search}`;

    if (currentUrl !== locationUrl) {
      window.history.replaceState(current.historyState, "", currentUrl);
    }

    setLocationState(current);
    setIsLoading(false);

    const handlePopState = () => {
      syncFromLocation();
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [syncFromLocation]);

  const handleNavigateView = (view: ShellView) => {
    commitShellState(
      {
        ...locationState.shellState,
        view,
      },
      DEFAULT_HISTORY_STATE,
      "push",
    );
  };

  const handleStateChange = (patch: Partial<ShellUrlState>) => {
    commitShellState(
      {
        ...locationState.shellState,
        ...patch,
      },
      locationState.historyState,
      "push",
    );
  };

  const handleOpenDoctorView = () => {
    commitShellState(
      createDoctorDrillState(locationState.shellState),
      {
        backView: locationState.shellState.view,
      },
      "push",
    );
  };

  const handleGoBack = () => {
    if (typeof window !== "undefined") {
      window.history.back();
    }
  };

  return (
    <AppShell
      authority={SHELL_AUTHORITY}
      historyState={locationState.historyState}
      isLoading={isLoading}
      onGoBack={handleGoBack}
      onNavigateView={handleNavigateView}
      onOpenDoctorView={handleOpenDoctorView}
      onStateChange={handleStateChange}
      state={locationState.shellState}
    />
  );
}
