import { decodeProductCatalogue, localProductFields, portionNutrition, productRequestUrl } from "../productCatalogue";

const product = {
  code: "0036000291452",
  product_name: "  Sample soup ",
  brands: "Sample",
  ingredients_text: "Water, salt",
  nutrition_data_per: "100g",
  nutriments: { "energy-kcal_100g": 46, proteins_100g: 0, fat_100g: -1, carbohydrates_100g: null },
};

it("accepts a matching product and retains verified zeroes without guessing its nutrition basis", () => {
  expect(decodeProductCatalogue({ product }, product.code, "2026-12-02")).toEqual({
    product_name: "Sample soup",
    product_brand: "Sample",
    product_ingredients: "Water, salt",
    product_kcal: 46,
    product_protein: 0,
    product_source: "https://world.openfoodfacts.org/product/0036000291452",
    product_retrieved: "2026-12-02",
  });
  expect(decodeProductCatalogue({ product }, "0000000000000", "2026-12-02")).toBeUndefined();
  expect(decodeProductCatalogue({ product: { code: product.code } }, product.code, "2026-12-02")).toBeUndefined();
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
