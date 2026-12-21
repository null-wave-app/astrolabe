import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useAppStore } from "../../store/app";

/** A soft F5 only after the app actually lost focus (or became hidden), not on initial mount. */
export function useRefreshOnAppFocus() {
  const qc = useQueryClient();
  useEffect(() => {
    let away = false;
    const markAway = () => { away = true; };
    const refreshIfBack = () => {
      if (!away || document.visibilityState === "hidden") return;
      away = false; // focus + visibilitychange commonly arrive as a pair
      // Tab switching invalidates once openRepo finishes; fetching during that gap could cache
      // the previous backend-active repo under the next repo's key.
      if (useAppStore.getState().repoTransitionPath) return;
      void qc.invalidateQueries();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") markAway();
      else if (document.hasFocus()) refreshIfBack();
    };
    window.addEventListener("blur", markAway);
    window.addEventListener("focus", refreshIfBack);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", markAway);
      window.removeEventListener("focus", refreshIfBack);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [qc]);
}
