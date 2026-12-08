import { getFrontMatterInfo, parseYaml } from "obsidian";
import { appendReceiptTable, sameFiscalReceipt } from "src/lib/noteScanner/electronicReceipt";
import type { ScanDraft } from "src/lib/noteScanner/scannedCode";

export function receiptSectionForNote(content: string, section: NonNullable<ScanDraft["section"]>): string | undefined {
  const { exists, frontmatter } = getFrontMatterInfo(content);
  const properties: unknown = exists ? parseYaml(frontmatter) : null;
  if (!properties || typeof properties !== "object" || Array.isArray(properties) ||
      !sameFiscalReceipt(properties as Record<string, unknown>, section.fields)) return;
  return appendReceiptTable(content, section.markdown);
}
