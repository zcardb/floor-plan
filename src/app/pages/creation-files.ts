const imageExtensions = ["jpg", "jpeg", "png", "webp"];
const documentExtensions = ["pdf", "dxf", "json"];
export const CREATION_ACCEPT = [...imageExtensions, ...documentExtensions].map(ext => "." + ext).join(",");

export const extension = (file: File) => /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase() ?? "";
export const isPlan = (file: File) => ["dxf", "json"].includes(extension(file));
export const isPhoto = (file: File) => imageExtensions.includes(extension(file));

export function creationFileError(files: File[]): string {
  if (files.some(file => !isPhoto(file) && !documentExtensions.includes(extension(file)))) return "支持 JPG、PNG、WebP、PDF、DXF 和 JSON";
  if (files.some(file => file.size > 10 * 1024 * 1024)) return "单个文件不能超过 10 MB";
  if (files.some(file => !file.size)) return "文件内容为空";
  if (files.length > 1 && files.some(file => !isPhoto(file))) return "PDF、DXF 或 JSON 需单独提交";
  if (files.length > 3) return "最多添加 3 张图片";
  return "";
}
