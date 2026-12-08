import { loadAppLocal, saveAppLocal } from "src/lib/appStorage";

const key = "scanner.allowProductCatalogue";

export function productCatalogueAllowed(): boolean {
  return loadAppLocal(key) === "true";
}

export function setProductCatalogueAllowed(allowed: boolean): void {
  saveAppLocal(key, String(allowed));
}
