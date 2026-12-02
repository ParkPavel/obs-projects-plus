interface AgendaSummaryItem {
  id: string;
  title: string;
  time: string;
  dateStr?: string | undefined;
}

export function compactAgenda(
  today: readonly AgendaSummaryItem[],
  allDay: readonly AgendaSummaryItem[],
  upcoming: readonly AgendaSummaryItem[],
): AgendaSummaryItem[] {
  const unique = new Map<string, AgendaSummaryItem>();
  for (const row of [...today, ...allDay, ...upcoming]) {
    if (!unique.has(row.id)) unique.set(row.id, {
      id: row.id, title: row.title, time: row.time, dateStr: row.dateStr,
    });
    if (unique.size === 4) break;
  }
  return [...unique.values()];
}
