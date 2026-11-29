/**
 * 网络状态判定（纯函数 + 可注入端口）。
 *
 * 只区分两件事，用于给出诚实的用户反馈：
 * - `offline`：设备当前明确无网（`networkType === "none"`），请求还没发出；
 * - `online`：有网，请求失败/超时属于服务侧或弱网问题，不能说成“没有网络”。
 *
 * `uni.getNetworkType` 与 `uni.onNetworkStatusChange` 由 `stores/network.ts` 接入，
 * 这里只做纯判定，Node `test:unit` 可以直接覆盖全部状态迁移。
 */

export type NetworkStatus = "unknown" | "online" | "offline";

export interface NetworkPorts {
  /** 读取当前网络类型；失败时回调 error。 */
  current(success: (networkType: string) => void, fail: () => void): void;
  /** 订阅系统网络变化，返回取消订阅函数。 */
  subscribe(listener: (networkType: string) => void): () => void;
}

/** 只有 `none` 是明确离线；`unknown` 之外的类型（wifi/4g/ethernet…）都算在线。 */
export function networkStatusOf(networkType: unknown): NetworkStatus {
  if (typeof networkType !== "string" || !networkType) return "unknown";
  return networkType === "none" ? "offline" : "online";
}

export interface NetworkMonitor {
  status(): NetworkStatus;
  /** 在线或未知时都返回 false：只有明确无网才跳过请求。 */
  offline(): boolean;
  /**
   * 等待首次网络探测结算后返回当时的状态。
   *
   * `uni.getNetworkType` 是异步回调接口，冷启动瞬间 `status()` 仍是
   * `unknown`。凡是“要根据是否离线决定发不发请求”的路径都必须先 await 它，
   * 否则断网冷启动会被误判成在线，发出必然失败的请求并清掉本地凭据。
   *
   * 首次探测成功、失败或超时（默认 200ms）后都会结算，绝不永久挂起。
   */
  ensureReady(timeoutMs?: number): Promise<NetworkStatus>;
  /** 重新读取当前网络类型并广播。 */
  refresh(): void;
  /** 订阅状态变化（来自系统事件或 refresh）。 */
  onChange(listener: (status: NetworkStatus) => void): () => void;
  dispose(): void;
}

/**
 * 网络监听器。
 *
 * 系统网络的抖动会连续触发多次事件，因此只在状态真的发生变化时才广播，
 * 避免页面重复触发恢复重拉。初次订阅时同步一次 `current()` 结果。
 */
export function createNetworkMonitor(ports: NetworkPorts): NetworkMonitor {
  let status: NetworkStatus = "unknown";
  const listeners = new Set<(status: NetworkStatus) => void>();

  // 首次网络探测的结算信号：`refresh()` 的 current() 回调（成功或失败）
  // 或超时都会兑现，避免任何调用方永久等待。
  let probed = false;
  let notifyProbed: (() => void) | null = null;
  const probedSignal = new Promise<void>((resolve) => {
    notifyProbed = resolve;
  });
  function markProbed() {
    if (probed) return;
    probed = true;
    notifyProbed?.();
    notifyProbed = null;
  }

  function apply(next: NetworkStatus) {
    if (next === status) return;
    // unknown 只在首次读取失败时出现；已有明确结论时不退回未知。
    if (next === "unknown" && status !== "unknown") return;
    status = next;
    for (const listener of [...listeners]) listener(status);
  }

  const unsubscribe = ports.subscribe((networkType) =>
    apply(networkStatusOf(networkType)),
  );

  function refresh() {
    ports.current(
      (networkType) => {
        apply(networkStatusOf(networkType));
        markProbed();
      },
      () => {
        apply("unknown");
        markProbed();
      },
    );
  }
  refresh();

  /** 首次探测结算或超时后返回当时的状态；重复调用立即返回。 */
  function ensureReady(timeoutMs = 200): Promise<NetworkStatus> {
    if (probed) return Promise.resolve(status);
    return new Promise<NetworkStatus>((resolve) => {
      let done = false;
      const settle = () => {
        if (done) return;
        done = true;
        resolve(status);
      };
      void probedSignal.then(settle);
      // 平台回调可能不返回（原生异常、缺 uni 实现）：超时后按当前已知状态结算。
      setTimeout(settle, timeoutMs);
    });
  }

  return {
    status: () => status,
    offline: () => status === "offline",
    ensureReady,
    refresh,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      unsubscribe();
      listeners.clear();
    },
  };
}
