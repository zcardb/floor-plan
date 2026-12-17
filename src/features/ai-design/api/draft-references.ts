function jpeg(canvas: HTMLCanvasElement) {
  for (const quality of [0.91, 0.76, 0.55, 0.36]) {
    const uri = canvas.toDataURL("image/jpeg", quality);
    if (uri.length <= 560000 && uri.startsWith("data:image/jpeg;")) return uri;
  }
  throw new Error("图纸细节过多，请裁剪到户型区域后重新提交");
}

async function photo(file: File) {
  const source = await createImageBitmap(file).catch(() => { throw new Error("图片无法读取，请重新导出 JPG、PNG 或 WebP"); });
  try {
    const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext("2d", { alpha: false })!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return jpeg(canvas);
  } finally {
    source.close();
  }
}

async function pdfPages(file: File, signal: AbortSignal) {
  const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const task = pdf.getDocument({ data, maxImageSize: 32_000_000, useSystemFonts: true });
  const abort = () => { void task.destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const doc = await task.promise;
    const images = [];
    for (let i = 1; i <= Math.min(3, doc.numPages); i++) {
      signal.throwIfAborted();
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1600 / Math.max(base.width, base.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      images.push(jpeg(canvas));
      page.cleanup();
    }
    return { images, notes: doc.numPages > 3 ? ["PDF 共 " + doc.numPages + " 页，本次仅读取前 3 页。"] : [] };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof pdf.PasswordException) throw new Error("PDF 已加密，请解密后重试");
    throw new Error("无法读取 PDF，请将户型图导出为图片后重试");
  } finally {
    signal.removeEventListener("abort", abort);
    await task.destroy();
  }
}

export async function draftReferences(files: File[], signal: AbortSignal): Promise<{ images: string[]; notes: string[] }> {
  if (files.length === 1 && /\.pdf$/i.test(files[0].name)) return pdfPages(files[0], signal);
  const images = [];
  for (const file of files) {
    signal.throwIfAborted();
    images.push(await photo(file));
  }
  return { images, notes: [] };
}
