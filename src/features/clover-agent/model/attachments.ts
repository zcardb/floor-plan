import { CHAT_LIMITS } from "./protocol";
import type { AgentComment } from "./comments";

/** Downsample locally and strip original metadata. Blob URLs must never cross the socket. */
async function photo(source: Blob) {
  const image = await createImageBitmap(source);
  try {
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 1440 / Math.max(image.width, image.height));
    for (let pass = 0; pass < 6; pass++, scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", 0.84);
      if (url.length <= CHAT_LIMITS.maxImageChars) return url;
    }
    throw new Error("image too large");
  } finally {
    image.close();
  }
}

export async function prepareContent(text: string, files: File[], pending: AgentComment[], alive: (c: AgentComment) => boolean) {
  const comments = [];
  const images = [];
  for (const comment of pending) {
    const { id, number, target, targetLabel, text, images: previews } = comment;
    const imageUrls = [];
    for (const { url } of previews) {
      if (!url.startsWith("blob:")) throw new Error("not a local image");
      imageUrls.push(await photo(await (await fetch(url)).blob()));
    }
    comments.push({ id, number, target, targetLabel, text, imageUrls, orphaned: !alive(comment) });
  }
  for (const file of files) images.push(await photo(file));
  return { text, images, comments };
}
