function jpeg(canvas: HTMLCanvasElement) {
  // 图纸优先保留文字分辨率，压缩后仍过大才降低像素数。上限包括 data URL 头。
  let current = canvas;
  for (let pass = 0; pass < 5; pass++) {
    for (const quality of [0.9, 0.76, 0.6]) {
      const uri = current.toDataURL("image/jpeg", quality);
      if (uri.length <= 240000 && /^data:image\/jpeg;base64,.+/.test(uri)) return uri;
    }
    if (pass === 4) break;
    const reduced = document.createElement("canvas");
    reduced.width = Math.max(1, Math.round(current.width * 0.75));
    reduced.height = Math.max(1, Math.round(current.height * 0.75));
    const ctx = reduced.getContext("2d");
    if (!ctx) break;
    ctx.drawImage(canvas, 0, 0, reduced.width, reduced.height);
    current = reduced;
  }
  throw new Error("图纸细节过多，请裁剪到户型区域后重新提交");
}

async function photo(file: File, signal: AbortSignal) {
  const source = await createImageBitmap(file).catch(() => {
    signal.throwIfAborted();
    throw new Error("图片无法读取，请重新导出 JPG、PNG 或 WebP");
  });
  try {
    signal.throwIfAborted();
    const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("无法压缩图片，请换用较小的图片");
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
  let closing: Promise<void> | undefined;
  const abort = () => { closing = task.destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const doc = await task.promise;
    if (!doc.numPages) throw new Error("PDF 没有可用页面");
    const images = [];
    for (let i = 1; i <= Math.min(3, doc.numPages); i++) {
      signal.throwIfAborted();
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1600 / Math.max(base.width, base.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        signal.throwIfAborted();
        images.push(jpeg(canvas));
      } finally {
        page.cleanup();
      }
    }
    return { images, notes: doc.numPages > 3 ? ["PDF 共 " + doc.numPages + " 页，本次仅读取前 3 页。"] : [] };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof pdf.PasswordException) throw new Error("PDF 已加密，请解密后重试");
    throw new Error("无法读取 PDF，请将户型图导出为图片后重试");
  } finally {
    signal.removeEventListener("abort", abort);
    await (closing ?? task.destroy());
  }
}

export async function draftReferences(files: File[], signal: AbortSignal): Promise<{ images: string[]; notes: string[] }> {
  signal.throwIfAborted();
  if (files.some(file => !file.size || file.size > 10 * 1024 * 1024)) throw new Error("单个文件不能为空或超过 10 MB");
  if (files.some(file => /\.pdf$/i.test(file.name) || file.type === "application/pdf")) {
    if (files.length !== 1) throw new Error("PDF 需单独提交");
    return pdfPages(files[0], signal);
  }
  if (files.length > 3) throw new Error("最多添加 3 张图片");
  if (files.some(file => !/\.(jpe?g|png|webp)$/i.test(file.name) && !/^image\/(jpeg|png|webp)$/.test(file.type))) {
    throw new Error("仅支持 JPG、PNG、WebP 或单个 PDF");
  }
  const images = [];
  for (const file of files) {
    signal.throwIfAborted();
    images.push(await photo(file, signal));
  }
  return { images, notes: [] };
}
