import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  createNetworkMonitor,
  type NetworkMonitor,
  type NetworkStatus,
} from "../network/monitor.ts";
import { createUniNetworkPorts } from "../network/platform.ts";

/**
 * 全局网络状态（轻量、只读投影）。
 *
 * 用 `uni.getNetworkType` + `uni.onNetworkStatusChange` 同步当前网络，
 * 并区分「当前明确未连接网络」与「请求失败/超时」两种反馈：
 * 只有 `offline` 表示设备无网，请求失败不代表没有网络。
 *
 * 恢复重拉不在本 store 里做，而是由页面控制器在 `online` 事件上
 * 只对处于网络错误态的资源触发一次（见 `lifecycle/error-recovery.ts`）。
 */
export const useNetworkStore = defineStore("network", () => {
  const monitor: NetworkMonitor = createNetworkMonitor(createUniNetworkPorts());
  const status = ref<NetworkStatus>(monitor.status());
  monitor.onChange((next) => {
    status.value = next;
  });
  /** 明确离线；未知与在线都返回 false，避免把失败一概说成没网。 */
  const offline = computed(() => status.value === "offline");
  const online = computed(() => status.value === "online");

  return {
    status,
    offline,
    online,
    /**
     * 等待首次网络探测结算。
     *
     * 冷启动时 `uni.getNetworkType` 还是异步在途，直接读 `offline` 会把
     * 「明确断网」误判成「未知 → 视为在线」，进而发出必然失败的刷新请求
     * 并清掉本地凭据。凡是要据离线与否决定发不发请求的路径，都必须先
     * await 它（缺省 200ms 超时后按当前已知状态结算）。
     */
    ensureReady: async (timeoutMs?: number) => {
      const next = await monitor.ensureReady(timeoutMs);
      status.value = next;
      return next;
    },
    /** 前后台切换、冷启动时同步一次当前网络。 */
    refresh: monitor.refresh,
    onChange: monitor.onChange,
    dispose: monitor.dispose,
  };
});
