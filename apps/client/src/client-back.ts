const interceptors: (() => boolean)[] = [];

/** 注册栈顶拦截器（如抽屉/弹层）；返回 true 表示已消费本次返回动作。 */
export function registerBackInterceptor(handler: () => boolean): () => void {
  interceptors.push(handler);
  return () => {
    const idx = interceptors.lastIndexOf(handler);
    if (idx >= 0) interceptors.splice(idx, 1);
  };
}

export function handleAndroidBackPress(): "handled" | "pass" {
  for (let i = interceptors.length - 1; i >= 0; i -= 1) {
    if (interceptors[i]?.()) return "handled";
  }
  return "pass";
}

declare global {
  interface Window {
    __hehuodaBack?: () => "handled" | "pass";
  }
}

if (typeof window !== "undefined") {
  window.__hehuodaBack = handleAndroidBackPress;
}
