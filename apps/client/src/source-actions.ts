import { Capacitor, registerPlugin } from "@capacitor/core";
import { resolvePublicSourceUrl } from "./source-url";

export interface SourceReaderPlugin {
  open(options: { url: string; title: string }): Promise<void>;
}

let cachedReader: SourceReaderPlugin | null = null;
function getSourceReader(): SourceReaderPlugin {
  if (!cachedReader) {
    cachedReader = registerPlugin<SourceReaderPlugin>("SourceReader");
  }
  return cachedReader;
}

export interface SourceCopyResult {
  status: "copied" | "manual" | "invalid";
  message: string;
  url: string;
}

export interface SourceOpenResult {
  status: "opened" | "invalid" | "error";
  message: string;
  url: string;
}

/** 仅在 navigator.clipboard 不可用或拒绝时使用的同步降级复制。 */
function legacyCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const previousFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
  document.body.append(field);
  field.select();
  try {
    return (
      typeof document.execCommand === "function" && document.execCommand("copy")
    );
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export async function writeClipboardText(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

export async function copyValidatedSourceUrl(
  rawUrl: unknown,
): Promise<SourceCopyResult> {
  const source = resolvePublicSourceUrl(rawUrl);
  if (!source) {
    return {
      status: "invalid",
      message: "来源地址无效，无法打开或复制。",
      url: "",
    };
  }
  const ok = await writeClipboardText(source.url);
  if (ok) {
    return {
      status: "copied",
      message: "官方链接已复制，请在浏览器中粘贴核对原文。",
      url: source.url,
    };
  }
  return {
    status: "manual",
    message: "未能自动复制，请选中下方原地址手动复制后在浏览器打开。",
    url: source.url,
  };
}

export function isAndroidNativeReader(): boolean {
  return (
    import.meta.env.MODE === "android" ||
    (typeof Capacitor !== "undefined" &&
      typeof Capacitor.isNativePlatform === "function" &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === "android")
  );
}

export async function openValidatedSource(
  rawUrl: unknown,
  title = "官方原文",
): Promise<SourceOpenResult> {
  const source = resolvePublicSourceUrl(rawUrl);
  if (!source) {
    return {
      status: "invalid",
      message: "来源地址无效，无法打开。",
      url: "",
    };
  }
  if (isAndroidNativeReader()) {
    try {
      await getSourceReader().open({
        url: source.url,
        title: title.trim() || "官方原文",
      });
      return { status: "opened", message: "", url: source.url };
    } catch {
      return {
        status: "error",
        message:
          "暂时无法打开内置原文阅读器，请使用下方「复制链接」到浏览器核对。",
        url: source.url,
      };
    }
  }
  if (typeof window !== "undefined" && typeof window.open === "function") {
    try {
      // 带 noopener 时浏览器按 HTML 规范返回 null，不能以此判定失败。
      window.open(source.url, "_blank", "noopener,noreferrer");
      return { status: "opened", message: "", url: source.url };
    } catch {
      return {
        status: "error",
        message: "浏览器阻止了新窗口，请点击链接或复制地址到浏览器打开。",
        url: source.url,
      };
    }
  }
  return {
    status: "error",
    message: "浏览器拦截了新窗口，请点击链接或复制地址到浏览器打开。",
    url: source.url,
  };
}
