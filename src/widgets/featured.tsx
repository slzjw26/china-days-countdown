import { Widget } from "@raycast/api";
import { itemActions, itemTooltip, useWidgetCountdowns } from "../components/widget-actions";
import { countdownText } from "../lib/overview";

/** A date-based count stays fixed across rest days, unlike a running timer. */
export default function Featured() {
  const { rows, today, isLoading, actions, empty } = useWidgetCountdowns();
  const row = rows[0];
  return (
    <Widget.Stats isLoading={isLoading} actions={actions}>
      {empty}
      {row && (
        <Widget.Stats.Item
          id={row.event.id}
          title={row.event.title}
          value={countdownText(row, today, true)}
          isStale={!!row.warning && !row.estimated}
          tooltip={itemTooltip(row)}
          actions={itemActions(row.event.id)}
        />
      )}
    </Widget.Stats>
  );
}
