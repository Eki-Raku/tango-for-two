import { isDesktopRuntime } from "~/lib/runtime-config";

const MAX_NATIVE_DOWNLOAD_BYTES = 128 * 1024 * 1024;

function readDownloadBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("文件内容无法读取，请重试。"));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("文件内容无法读取，请重试。"));
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}

export async function downloadBlob(blob: Blob, filename: string, isCurrent?: () => boolean) {
  if (isCurrent && !isCurrent()) return;
  if (isDesktopRuntime()) {
    if (blob.size === 0 || blob.size > MAX_NATIVE_DOWNLOAD_BYTES) {
      throw new Error("文件为空或超过保存大小限制。");
    }
    const { invoke } = await import("@tauri-apps/api/core");
    const contentBase64 = await readDownloadBase64(blob);
    if (isCurrent && !isCurrent()) return;
    await invoke("save_download", { filename, contentBase64 });
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function downloadBasename(name: string, fallback: string) {
  return Array.from(name.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_").trim()).slice(0, 48).join("") || fallback;
}
