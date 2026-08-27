import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { SHELL_AUTHORITY } from "./shell/authority.js";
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
import { AppScreen, createAppRuntime } from "./secure-app.js";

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
  const [runtime] = useState(() =>
    createAppRuntime({
      authority: SHELL_AUTHORITY,
    }),
  );
  const [locationState, setLocationState] = useState<ShellLocation>(() =>
    readLocationState(),
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    typeof window !== "undefined",
  );
  const runtimeSnapshot = useSyncExternalStore(
    runtime.subscribe.bind(runtime),
    runtime.getSnapshot.bind(runtime),
    runtime.getSnapshot.bind(runtime),
  );

  const commitShellState = useCallback(
    (
      nextState: ShellUrlState,
      nextHistoryState: ShellHistoryState,
      mode: "push" | "replace",
    ) => {
      const normalizedState = normalizeShellState(nextState, SHELL_AUTHORITY);
      const nextUrl = toUrl(normalizedState);
      const currentUrl =
        typeof window === "undefined"
          ? toUrl(locationState.shellState)
          : `${window.location.pathname}${window.location.search}`;

      if (
        nextUrl === currentUrl &&
        nextHistoryState.backView === locationState.historyState.backView
      ) {
        setIsLoading(false);
        return;
      }

      if (typeof window !== "undefined") {
        const commit =
          mode === "replace"
            ? window.history.replaceState.bind(window.history)
            : window.history.pushState.bind(window.history);
        commit(nextHistoryState, "", nextUrl);
      }

      setLocationState({
        historyState: nextHistoryState,
        shellState: normalizedState,
      });
      setIsLoading(false);
    },
    [locationState.historyState.backView, locationState.shellState],
  );

  const syncFromLocation = useCallback(() => {
    setLocationState(readLocationState());
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void runtime.bootstrapSession();
  }, [runtime]);

  useEffect(() => {
    void runtime.reconcile(locationState.shellState);
  }, [locationState.shellState, runtime]);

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

  const handleSubmitLogin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runtime.submitLogin();
  };

  return (
    <AppScreen
      authority={SHELL_AUTHORITY}
      historyState={locationState.historyState}
      isShellLoading={isLoading}
      onGoBack={handleGoBack}
      onLogout={() => {
        void runtime.logout();
      }}
      onNavigateView={handleNavigateView}
      onOpenDoctorView={handleOpenDoctorView}
      onPasswordChange={(password) => {
        runtime.updatePassword(password);
      }}
      onRetrySession={() => {
        void runtime.bootstrapSession();
      }}
      onRetrySummary={() => {
        void runtime.retrySummary();
      }}
      onStateChange={handleStateChange}
      onSubmitLogin={handleSubmitLogin}
      onUsernameChange={(username) => {
        runtime.updateUsername(username);
      }}
      runtimeSnapshot={runtimeSnapshot}
      shellState={locationState.shellState}
    />
  );
}
