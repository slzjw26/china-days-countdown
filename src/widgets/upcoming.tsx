import { Color, Icon, Widget } from "@raycast/api";
import { itemActions, itemTooltip, useWidgetCountdowns } from "../components/widget-actions";
import { countdownText, countdownTone } from "../lib/overview";

const colors = { normal: Color.PrimaryText, soon: Color.Blue, warning: Color.Orange, expired: Color.SecondaryText };

/** Three rows fit a single column even at the narrowest widget size. */
export default function Upcoming() {
  const { rows, today, pinnedId, isLoading, actions, empty } = useWidgetCountdowns();
  return (
    <Widget.List layout="rows" isLoading={isLoading} actions={actions}>
      {empty}
      {rows.map((row) => {
        const { id, title, targetDate } = row.event;
        const date = targetDate.slice(0, 4) === today.slice(0, 4) ? targetDate.slice(5).replace("-", "/") : targetDate;
        return (
          <Widget.List.Item
            key={id}
            id={id}
            title={title}
            subtitle={date}
            icon={id === pinnedId ? Icon.Pin : Icon.Calendar}
            accessories={[
              {
                text: { value: countdownText(row, today, true), color: colors[countdownTone(row, today)] },
                tooltip: itemTooltip(row),
              },
            ]}
            actions={itemActions(id)}
          />
        );
      })}
    </Widget.List>
  );
}
