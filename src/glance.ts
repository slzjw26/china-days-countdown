import { environment, launchCommand, LaunchType, updateCommandMetadata } from "@raycast/api";
import { featuredRows } from "./lib/overview";
import { showError, store, timeZone } from "./lib/runtime";
import { loadCachedSnapshot, loadSnapshot, menuTitle } from "./lib/snapshot";

/** Background runs refresh the subtitle. An explicit launch opens the detail without waiting for a download. */
export default async function Glance() {
  const interactive = environment.launchType === LaunchType.UserInitiated;
  let subtitle: string;
  let eventId: string | undefined;
  try {
    const snapshot = await (interactive ? loadCachedSnapshot : loadSnapshot)(store, timeZone());
    const row = featuredRows(snapshot)[0];
    subtitle = !row && snapshot.invalidCount ? "倒计时读取失败" : menuTitle(row, snapshot.today);
    eventId = row?.event.id;
  } catch {
    subtitle = "倒计时读取失败";
  }

  try {
    await updateCommandMetadata({ subtitle });
  } catch (error) {
    // A host metadata error should not prevent the user from reaching the list.
    if (!interactive) throw error;
  }
  if (!interactive) return;
  try {
    await launchCommand({
      name: "countdowns",
      type: LaunchType.UserInitiated,
      context: eventId ? { eventId } : undefined,
    });
  } catch (error) {
    await showError("打开倒计时失败", error);
  }
}
