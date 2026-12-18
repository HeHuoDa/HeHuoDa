import type { Router, RouteLocationNormalized } from "vue-router";

export interface HistoryEntrySnapshot {
  scrollX: number;
  scrollY: number;
  competitionId?: string;
  expandedStageIds?: string[];
}

export interface PendingRestore {
  key: string;
  scrollX: number;
  scrollY: number;
  competitionId?: string;
  expandedStageIds?: string[];
}

const MAX_ENTRIES = 60;

export interface HistoryTracker {
  currentKey(): string;
  saveSnapshot(patch: Partial<HistoryEntrySnapshot>): void;
  getSnapshot(key?: string): HistoryEntrySnapshot | undefined;
  consumePendingScroll(expectedKey?: string): PendingRestore | null;
  peekPendingScroll(): PendingRestore | null;
  canGoBack(): boolean;
  attach(router: Router): void;
  dispose(): void;
}

export function createHistoryTracker(): HistoryTracker {
  const stack: number[] = [0];
  let stackIndex = 0;
  let nextSlotId = 1;
  let currentFullPath = "/";
  const entries = new Map<string, HistoryEntrySnapshot>();
  let pendingNav:
    | { type: "push" }
    | { type: "replace" }
    | { type: "pop"; delta: number }
    | null = null;
  let pendingRestore: PendingRestore | null = null;
  let removeHistoryListener: (() => void) | null = null;
  let removeScrollListener: (() => void) | null = null;
  let prevScrollRestoration: History["scrollRestoration"] | null = null;

  const keyOf = (slot: number, fullPath: string) => `${slot}:${fullPath}`;
  const currentKey = () => keyOf(stack[stackIndex] ?? 0, currentFullPath);

  function setEntry(key: string, snapshot: HistoryEntrySnapshot) {
    if (entries.has(key)) entries.delete(key);
    entries.set(key, snapshot);
    while (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
      else break;
    }
  }

  function saveSnapshot(patch: Partial<HistoryEntrySnapshot>) {
    const key = currentKey();
    const prev = entries.get(key) ?? { scrollX: 0, scrollY: 0 };
    setEntry(key, { ...prev, ...patch });
  }

  function captureWindowScroll() {
    if (typeof window === "undefined") return;
    saveSnapshot({
      scrollX: window.scrollX ?? 0,
      scrollY: window.scrollY ?? 0,
    });
  }

  function attach(router: Router) {
    currentFullPath = router.currentRoute.value.fullPath || "/";
    if (
      typeof window !== "undefined" &&
      window.history &&
      "scrollRestoration" in window.history
    ) {
      try {
        prevScrollRestoration = window.history.scrollRestoration;
        window.history.scrollRestoration = "manual";
      } catch {
        prevScrollRestoration = null;
      }
    }
    const history = router.options.history;
    removeHistoryListener = history.listen((_to, _from, info) => {
      captureWindowScroll();
      pendingNav = { type: "pop", delta: info.delta };
    });

    const origPush = router.push.bind(router);
    router.push = ((...args: Parameters<Router["push"]>) => {
      if (!pendingNav) pendingNav = { type: "push" };
      return origPush(...args);
    }) as Router["push"];

    const origReplace = router.replace.bind(router);
    router.replace = ((...args: Parameters<Router["replace"]>) => {
      if (!pendingNav) pendingNav = { type: "replace" };
      return origReplace(...args);
    }) as Router["replace"];

    router.beforeEach((_to, from) => {
      if (pendingNav?.type !== "pop" && from.matched.length > 0) {
        captureWindowScroll();
      }
    });

    router.afterEach((to: RouteLocationNormalized, from, failure) => {
      if (failure) {
        pendingNav = null;
        return;
      }
      if (from.matched.length === 0) {
        currentFullPath = to.fullPath;
        pendingRestore = null;
        pendingNav = null;
        return;
      }
      if (pendingNav?.type === "pop") {
        const delta = pendingNav.delta || -1;
        stackIndex = Math.max(
          0,
          Math.min(stack.length - 1, stackIndex + delta),
        );
        currentFullPath = to.fullPath;
        const key = currentKey();
        const saved = entries.get(key);
        if (saved) {
          pendingRestore = { key, ...saved };
        } else {
          pendingRestore = { key, scrollX: 0, scrollY: 0 };
        }
      } else if (pendingNav?.type === "replace") {
        const oldKey = currentKey();
        if (oldKey !== keyOf(stack[stackIndex] ?? 0, to.fullPath)) {
          entries.delete(oldKey);
        }
        currentFullPath = to.fullPath;
        pendingRestore = null;
      } else {
        stack.splice(stackIndex + 1);
        const slot = nextSlotId++;
        stack.push(slot);
        stackIndex = stack.length - 1;
        currentFullPath = to.fullPath;
        pendingRestore = null;
      }
      pendingNav = null;
    });

    if (typeof window !== "undefined") {
      let scrollTimer: ReturnType<typeof setTimeout> | undefined;
      const onScroll = () => {
        if (scrollTimer !== undefined) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
          scrollTimer = undefined;
          captureWindowScroll();
        }, 60);
      };
      window.addEventListener("scroll", onScroll, { passive: true });
      removeScrollListener = () => {
        if (scrollTimer !== undefined) clearTimeout(scrollTimer);
        window.removeEventListener("scroll", onScroll);
      };
    }
  }

  return {
    currentKey,
    saveSnapshot,
    getSnapshot(key?: string) {
      return entries.get(key ?? currentKey());
    },
    consumePendingScroll(expectedKey?: string) {
      if (!pendingRestore) return null;
      if (expectedKey && pendingRestore.key !== expectedKey) return null;
      const value = pendingRestore;
      pendingRestore = null;
      return value;
    },
    peekPendingScroll() {
      return pendingRestore;
    },
    canGoBack() {
      return stackIndex > 0;
    },
    attach,
    dispose() {
      removeHistoryListener?.();
      removeHistoryListener = null;
      removeScrollListener?.();
      removeScrollListener = null;
      if (
        prevScrollRestoration !== null &&
        typeof window !== "undefined" &&
        window.history &&
        "scrollRestoration" in window.history
      ) {
        try {
          window.history.scrollRestoration = prevScrollRestoration;
        } catch {
          // 忽略只读环境
        }
        prevScrollRestoration = null;
      }
    },
  };
}

const trackerRegistry = new WeakMap<Router, HistoryTracker>();

export function bindRouterHistoryTracker(router: Router): HistoryTracker {
  const existing = trackerRegistry.get(router);
  if (existing) return existing;
  const tracker = createHistoryTracker();
  tracker.attach(router);
  trackerRegistry.set(router, tracker);
  return tracker;
}

export function getRouterHistoryTracker(
  router: Router | undefined,
): HistoryTracker | undefined {
  return router ? trackerRegistry.get(router) : undefined;
}
