import type { NetworkPorts } from "./monitor.ts";

/**
 * `uni` 网络能力的端口实现。
 *
 * 每次调用都从运行时读取 `uni`（不在模块加载期捕获），因此 Node 单测可以先
 * 安装替身再构造端口，也不会在 H5/App 之外的构建里留下平台专有引用。
 * 取不到 `uni` 时退化为“未知”：不把未知当作离线，避免误跳过请求。
 */
export function createUniNetworkPorts(): NetworkPorts {
  const runtime = () =>
    typeof uni === "undefined"
      ? null
      : (uni as unknown as Record<string, unknown>);

  function readType(result: unknown): string | null {
    const type = (result as { networkType?: unknown } | null)?.networkType;
    return typeof type === "string" && type ? type : null;
  }

  return {
    current(success, fail) {
      const api = runtime();
      const getNetworkType = api?.getNetworkType as
        | ((options: {
            success: (result: unknown) => void;
            fail: () => void;
          }) => void)
        | undefined;
      if (typeof getNetworkType !== "function") {
        fail();
        return;
      }
      try {
        getNetworkType({
          success: (result) => {
            const type = readType(result);
            if (type) success(type);
            else fail();
          },
          fail: () => fail(),
        });
      } catch {
        fail();
      }
    },
    subscribe(listener) {
      const api = runtime();
      const onNetworkStatusChange = api?.onNetworkStatusChange as
        ((callback: (result: unknown) => void) => void) | undefined;
      const offNetworkStatusChange = api?.offNetworkStatusChange as
        ((callback?: (result: unknown) => void) => void) | undefined;
      if (typeof onNetworkStatusChange !== "function") return () => {};
      const callback = (result: unknown) => {
        const type = readType(result);
        if (type) listener(type);
      };
      try {
        onNetworkStatusChange(callback);
      } catch {
        return () => {};
      }
      return () => {
        try {
          offNetworkStatusChange?.(callback);
        } catch {
          /* 平台不支持取消订阅时不影响页面逻辑 */
        }
      };
    },
  };
}
