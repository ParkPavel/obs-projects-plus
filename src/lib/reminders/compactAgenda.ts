interface AgendaSummaryItem {
  id: string;
  title: string;
  time: string;
  dateStr?: string | undefined;
}

interface AgendaSummarySource extends AgendaSummaryItem {
  day?: string | undefined;
  spanInfo?: string | undefined;
}

interface AgendaSnapshot {
  readonly version: 1;
  readonly projectId: string;
  readonly day: string;
  readonly updatedAt: number;
  readonly entries: readonly Readonly<AgendaSummaryItem>[];
}

function clip(value: string | undefined, limit: number): string | undefined {
  if (!value || value.length <= limit) return value;
  // Avoid splitting a supplementary Unicode character at the cutoff.
  const prefix = value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${prefix}…`;
}

export function compactAgenda(
  projectId: string,
  day: string,
  groups: {
    today: readonly AgendaSummarySource[];
    allday: readonly AgendaSummarySource[];
    multiday: readonly AgendaSummarySource[];
    upcoming: readonly AgendaSummarySource[];
  },
  updatedAt: number,
): AgendaSnapshot {
  const entries: AgendaSummaryItem[] = [];
  const snapshot: AgendaSnapshot = { version: 1, projectId, day, updatedAt, entries };
  const seen = new Set<string>();
  for (const category of ["today", "allday", "multiday", "upcoming"] as const) {
    for (const row of groups[category]) {
      if (seen.has(row.id) || (category === "upcoming" && (!row.day || row.day <= day))) continue;
      seen.add(row.id);
      entries.push({ id: row.id, title: clip(row.title, 160) ?? "", time: clip(row.time, 48) ?? "",
        dateStr: clip(row.spanInfo ?? row.dateStr, 96) });
      if (entries.length === 4) return snapshot;
    }
  }
  return snapshot;
}

export function compactAgendaTarget(snapshot: AgendaSnapshot, projectId: string, entry: Readonly<AgendaSummaryItem>): string | undefined {
  return snapshot.projectId === projectId && snapshot.entries.includes(entry) ? entry.id : undefined;
}
