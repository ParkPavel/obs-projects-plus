import { readPropertyTypes } from "src/lib/visualizer/propertyTypes";
import type { FieldConfig } from "src/settings/base/settings";
import type { ScanFields, ScanValue } from "./scannedCode";

type PriorValue = ScanValue | null | undefined;

export interface ScanChange {
  key: string;
  before: PriorValue;
  after: ScanValue;
  expectedType?: string;
}

export type ScanChoices = ReadonlyMap<string, { change: ScanChange; included: boolean; source: string | undefined }>;

export function scanPreviewChoices(
  changes: readonly ScanChange[], sources: ReadonlyMap<string, string> | undefined, previous?: ScanChoices,
): Map<string, { change: ScanChange; included: boolean; source: string | undefined }> {
  const choices = new Map<string, { change: ScanChange; included: boolean; source: string | undefined }>();
  for (const change of changes) {
    const source = sources?.get(change.key);
    const existing = previous?.get(change.key);
    const same = existing && existing.source === source && Object.is(existing.change.before, change.before) &&
      Object.is(existing.change.after, change.after) && existing.change.expectedType === change.expectedType;
    const included = !previous ? isEmptyScanField(change.before) : Boolean(same && existing.included);
    choices.set(change.key, { change, included, source });
  }
  return choices;
}

export function isEmptyScanField(value: unknown): value is null | undefined | "" {
  return value === undefined || value === null || value === "";
}

export function planScanChanges(
  fields: ScanFields,
  current: Readonly<Record<string, unknown>>,
  schemas: readonly Record<string, FieldConfig>[],
  mappedTypes: Readonly<Record<string, string>> = {},
): { changes: ScanChange[]; blocked: string[] } {
  const types = readPropertyTypes(current);
  const changes: ScanChange[] = [];
  const blocked: string[] = [];
  for (const [key, after] of Object.entries(fields)) {
    const before = Object.hasOwn(current, key) ? current[key] : undefined;
    const explicitType = Object.hasOwn(mappedTypes, key) ? mappedTypes[key] : undefined;
    const expected = explicitType ?? (key === "receipt_date" ? "datetime" :
      key === "product_retrieved" ? "date" : key === "product_source" ? "url" : typeof after);
    const compatibleType = (type: string | undefined) => !type || type === expected ||
      (typeof after === "string" && type === "string");
    if (!compatibleType(types[key]) || schemas.some(schema => {
      const field = schema[key];
      return field && (field.formula || field.relation || field.rollup || !compatibleType(field.type));
    }) || (!isEmptyScanField(before) && typeof before !== typeof after)) {
      blocked.push(key);
      continue;
    }
    if (Object.is(before, after)) continue;
    changes.push({ key, before: before as PriorValue, after, ...(explicitType && { expectedType: explicitType }) });
  }
  return { changes, blocked };
}

export function scanChangesStillApply(
  changes: readonly ScanChange[],
  current: Readonly<Record<string, unknown>>,
  schemas: readonly Record<string, FieldConfig>[],
): boolean {
  const mappedTypes = Object.fromEntries(changes.flatMap(({ key, expectedType }) => expectedType ? [[key, expectedType]] : []));
  const checked = planScanChanges(Object.fromEntries(changes.map(({ key, after }) => [key, after])), current, schemas, mappedTypes);
  return checked.blocked.length === 0 && changes.every(({ key, before, after }) =>
    Object.is(current[key], before) || Object.is(current[key], after));
}
