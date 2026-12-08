import { decodeProductCatalogue, localProductFields, portionNutrition, productRequestUrl } from "../productCatalogue";

const product = {
  code: "0036000291452",
  product_name: "  Sample soup ",
  brands: "Sample",
  ingredients_text: "Water, salt",
  nutrition: { aggregated_set: { preparation: "as_sold", per: "100g", nutrients: {
    "energy-kcal": { value: 46, unit: "kcal" },
    proteins: { value: 0, unit: "g" },
    fat: { value: 10, unit: "g", modifier: "<" },
    carbohydrates: { value: 0, unit: "g", source: "estimate" },
  } } },
};

it("reads v3.6 as-sold values and retains verified zeroes without importing estimates", () => {
  expect(decodeProductCatalogue({ product }, product.code, "2026-12-02")).toEqual({
    product_name: "Sample soup",
    product_brand: "Sample",
    product_ingredients: "Water, salt",
    product_kcal: 46,
    product_protein: 0,
    product_nutrition_unit: "g",
    product_source: "https://world.openfoodfacts.org/product/0036000291452",
    product_retrieved: "2026-12-02",
  });
  expect(decodeProductCatalogue({ product }, "0000000000000", "2026-12-02")).toBeUndefined();
  expect(decodeProductCatalogue({ product: { code: product.code } }, product.code, "2026-12-02")).toBeUndefined();
});

it("leaves nutrition blank when only a prepared or per-serving aggregate is available", () => {
  const aggregated_set = product.nutrition.aggregated_set;
  for (const candidate of [{ ...aggregated_set, per: "serving" }, { ...aggregated_set, preparation: "prepared" }]) {
    const response = { product: { ...product, nutrition: { aggregated_set: candidate } } };
    const fields = decodeProductCatalogue(response, product.code, "2026-12-02");
    expect(fields?.["product_name"]).toBe("Sample soup");
    expect(fields?.["product_protein"]).toBeUndefined();
    expect(fields?.["product_nutrition_unit"]).toBeUndefined();
  }
});

it("only accepts supported barcode strings in the fixed online endpoint", () => {
  expect(new URL(productRequestUrl(product.code)).hostname).toBe("world.openfoodfacts.org");
  expect(() => productRequestUrl("https://other.example/")).toThrow();
});

it("copies only typed local fields and calculates a portion in the matching unit", () => {
  const fields = localProductFields({
    unrelated: "keep this in the other note",
    product_ingredients: "Water, salt",
    product_protein: 0,
    product_fat: 5,
    product_carbs: 1,
    product_kcal: 60,
    product_nutrition_unit: "ml",
  });
  expect(fields["unrelated"]).toBeUndefined();
  expect(portionNutrition(fields, 250, "ml")).toEqual({
    product_protein: 0, product_fat: 12.5, product_carbs: 2.5, product_kcal: 150,
  });
  expect(portionNutrition(fields, 250, "g")).toEqual({});
  expect(portionNutrition(fields, 0, "ml")).toEqual({});
});
