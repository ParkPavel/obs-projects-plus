import type { ScanFields } from "./scannedCode";

const productText = {
  product_name: "product_name",
  product_brand: "brands",
  product_ingredients: "ingredients_text",
} as const;

export const nutrition = {
  product_kcal: "energy-kcal_100g",
  product_protein: "proteins_100g",
  product_fat: "fat_100g",
  product_carbs: "carbohydrates_100g",
} as const;

const offOrigin = "https://world.openfoodfacts.org";

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 8000 ? trimmed : undefined;
}

function amount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function productRequestUrl(barcode: string): string {
  if (!/^(?:\d{8}|\d{13})$/.test(barcode)) throw new Error("Invalid catalogue barcode");
  const fields = ["code", "product_name", "brands", "ingredients_text", "nutriments", "nutrition_data_per"];
  return `${offOrigin}/api/v3.6/product/${barcode}?fields=${fields.join(",")}`;
}

export function decodeProductCatalogue(response: unknown, barcode: string, date: string): ScanFields | undefined {
  const product = object(object(response)?.["product"]);
  const returnedCode = product?.["code"];
  if (!product || typeof returnedCode !== "string" || !/^\d{8,14}$/.test(returnedCode) ||
      returnedCode.padStart(14, "0") !== barcode.padStart(14, "0")) return;

  const fields: ScanFields = {};
  for (const [key, property] of Object.entries(productText)) {
    const value = text(product[property]);
    if (value !== undefined) fields[key] = value;
  }

  const nutrients = object(product["nutriments"]);
  for (const [key, property] of Object.entries(nutrition)) {
    const value = amount(nutrients?.[property]);
    if (value !== undefined) fields[key] = value;
  }
  if (!Object.keys(fields).length) return;
  if (product["nutrition_data_per"] === "100ml") fields["product_nutrition_unit"] = "ml";
  fields["product_source"] = `${offOrigin}/product/${returnedCode}`;
  fields["product_retrieved"] = date;
  return fields;
}

export function localProductFields(note: Record<string, unknown>): ScanFields {
  const result: ScanFields = {};
  for (const key of [...Object.keys(productText), "product_source", "product_retrieved"]) {
    const value = text(note[key]);
    if (value !== undefined) result[key] = value;
  }
  for (const key of Object.keys(nutrition)) {
    const value = amount(note[key]);
    if (value !== undefined) result[key] = value;
  }
  const unit = note["product_nutrition_unit"];
  if (unit === "g" || unit === "ml") result["product_nutrition_unit"] = unit;
  return result;
}

export function portionNutrition(fields: ScanFields, size: number, unit: "g" | "ml"): ScanFields {
  if (!Number.isFinite(size) || size <= 0 || size > 100000 || fields["product_nutrition_unit"] !== unit) return {};
  const result: ScanFields = {};
  for (const key of Object.keys(nutrition)) {
    const value = amount(fields[key]);
    if (value !== undefined && Number.isFinite(value * (size / 100))) result[key] = value * (size / 100);
  }
  return result;
}
