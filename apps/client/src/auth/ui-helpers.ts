import type { Router } from "vue-router";
import { resolveReturnTarget } from "./return-target";

export function openModalDialog(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

export function closeModalDialog(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  if (typeof dialog.close === "function" && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function canUseInAppHistory(): boolean {
  if (typeof window === "undefined" || window.history.length <= 1) {
    return false;
  }
  if (typeof document === "undefined" || !document.referrer) {
    return true;
  }
  try {
    return new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function navigateBackSafely(
  router: Router,
  returnTo?: string,
  fallbackRoute = "/",
): void {
  const target = resolveReturnTarget(returnTo);
  if (target) {
    void router.replace(target);
    return;
  }
  if (fallbackRoute !== "/") {
    void router.replace(fallbackRoute);
    return;
  }
  if (canUseInAppHistory()) {
    router.back();
    return;
  }
  void router.replace("/");
}
