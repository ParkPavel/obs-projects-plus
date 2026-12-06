export async function decodeScannerPhoto(file: File, document: Document) {
  if (typeof createImageBitmap === "function") {
    const image = await createImageBitmap(file);
    return { image, width: image.width, height: image.height, release: () => image.close() };
  }
  const image = document.body.createEl("img", { attr: { alt: "", hidden: "" } });
  const url = URL.createObjectURL(file);
  const release = () => {
    URL.revokeObjectURL(url);
    image.remove();
  };
  try {
    image.src = url;
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, release };
  } catch (error) {
    release();
    throw error;
  }
}
