import type {
  RoleCalendarEntry,
  RoleCalendarMonth,
} from "~/lib/api";


const KIND_ORDER: Record<RoleCalendarEntry["entry_kind"], number> = {
  life_phase: 0,
  recurring_routine: 1,
  calendar_event: 2,
};

function semanticIdentity(entry: RoleCalendarEntry): string {
  const base = [
    entry.entry_kind,
    entry.title.replace(/\s+/g, "").toLocaleLowerCase(),
  ];
  if (entry.entry_kind === "life_phase") {
    return base.join("\u0000");
  }
  return [
    ...base,
    entry.activity_type,
    ...(entry.entry_kind === "recurring_routine"
      ? [entry.constraint_level, [...(entry.weekdays ?? [])].sort().join(",")]
      : []),
    entry.start_time ?? "",
    entry.end_time ?? "",
  ].join("\u0000");
}

function overlaps(
  left: RoleCalendarEntry,
  right: RoleCalendarEntry,
): boolean {
  return (
    semanticIdentity(left) === semanticIdentity(right)
    && left.start_date <= right.end_date
    && right.start_date <= left.end_date
  );
}

export function collectRoleWorldlineEntries(
  calendar: RoleCalendarMonth | null,
): RoleCalendarEntry[] {
  const unique = new Map<string, RoleCalendarEntry>();
  if (calendar?.current_phase) {
    unique.set(calendar.current_phase.calendar_ref, calendar.current_phase);
  }
  for (const day of calendar?.days ?? []) {
    for (const entry of day.entries) {
      unique.set(entry.calendar_ref, entry);
    }
  }
  const ordered = [...unique.values()].sort((left, right) => (
    left.start_date.localeCompare(right.start_date)
    || (left.start_time ?? "").localeCompare(right.start_time ?? "")
    || KIND_ORDER[left.entry_kind] - KIND_ORDER[right.entry_kind]
    || left.title.localeCompare(right.title)
  ));
  return ordered.filter((entry, index) => (
    !ordered.slice(0, index).some((existing) => overlaps(existing, entry))
  ));
}
