import { hasReceiptOcrPack, installReceiptOcrPack, ReceiptOcrPackError } from "../receiptOcr";
import type { App } from "obsidian";
import expected from "../receiptOcrPack.json";

function fixture() {
  const stat = jest.fn();
  const writeBinary = jest.fn();
  const app = { vault: { configDir: "Custom config", adapter: { stat, writeBinary } } } as unknown as App;
  return { app, stat, writeBinary };
}

it("looks for the pack in the vault's own configuration folder", async () => {
  const { app, stat } = fixture();
  stat.mockResolvedValue({ size: expected.bytes });
  await expect(hasReceiptOcrPack(app)).resolves.toBe(true);
  expect(stat).toHaveBeenCalledWith("Custom config/plugins/obs-projects-plus/receipt-ocr-v1.zip");
  stat.mockResolvedValue({ size: 20 });
  await expect(hasReceiptOcrPack(app)).resolves.toBe(false);
});

it("rejects files with the wrong size without reading or storing them", async () => {
  const { app, writeBinary } = fixture();
  const arrayBuffer = jest.fn();
  const file = { size: 20, arrayBuffer } as unknown as File;
  await expect(installReceiptOcrPack(app, file)).rejects.toBeInstanceOf(ReceiptOcrPackError);
  expect(arrayBuffer).not.toHaveBeenCalled();
  expect(writeBinary).not.toHaveBeenCalled();
});
