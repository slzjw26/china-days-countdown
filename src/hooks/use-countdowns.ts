import { useCallback, useEffect, useRef, useState } from "react";
import { environment, LaunchType } from "@raycast/api";
import { loadSnapshot, type Snapshot } from "../lib/snapshot";
import { store, timeZone } from "../lib/runtime";

/** Ignore older async results after reload/unmount; always release Raycast's loading state. */
export function useCountdowns(surface: "view" | "menu" | "widget" = "view") {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [isLoading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const sequence = useRef(0);
  const reload = useCallback(
    async (force = false) => {
      const ticket = ++sequence.current;
      setLoading(true);
      setError(undefined);
      try {
        // A host may still schedule a hidden menu. Stop before reading any events or downloading holidays.
        if (surface === "menu" && (await store.getItem("settings:menu-enabled")) !== "true") {
          if (ticket === sequence.current) setSnapshot(undefined);
          return;
        }
        const value = await loadSnapshot(store, timeZone(), force, undefined, undefined, (cached) => {
          if (ticket !== sequence.current) return;
          setSnapshot(cached);
          // A first non-loading render can end a hidden widget or menu worker.
          if (surface === "view" && !force) setLoading(false);
        });
        if (ticket === sequence.current) setSnapshot(value);
      } catch (error) {
        if (ticket === sequence.current) setError(error instanceof Error ? error.message : "读取失败，请重试");
      } finally {
        if (ticket === sequence.current) setLoading(false);
      }
    },
    [surface],
  );
  useEffect(() => {
    async function initialize() {
      try {
        if (surface === "menu" && environment.launchType === LaunchType.UserInitiated)
          await store.setItem("settings:menu-enabled", "true");
        await reload();
      } catch (error) {
        setError(error instanceof Error ? error.message : "读取失败");
        setLoading(false);
      }
    }
    void initialize();
    // Visible widgets and views may span midnight. The host schedules hidden runs.
    const timer = surface === "menu" ? undefined : setInterval(() => void reload(), 60_000);
    return () => {
      sequence.current++;
      if (timer) clearInterval(timer);
    };
  }, [surface, reload]);
  return { snapshot, isLoading, error, reload };
}
