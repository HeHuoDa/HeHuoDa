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
    /** 前后台切换、冷启动时同步一次当前网络。 */
    refresh: monitor.refresh,
    onChange: monitor.onChange,
    dispose: monitor.dispose,
  };
});
