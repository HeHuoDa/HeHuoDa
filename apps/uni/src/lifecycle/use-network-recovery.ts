import { onScopeDispose, watch } from "vue";
import { createRecoveryGate, type RecoveryGate } from "./error-recovery.ts";
import { useAppLifecycleStore } from "../stores/app-lifecycle.ts";
import { useNetworkStore } from "../stores/network.ts";
import type { NetworkStatus } from "../network/monitor.ts";

/**
 * 「仅错误态静默重拉」的触发规则（#220 契约 4）。
 *
 * 抽成纯函数的原因：两条触发源（联网恢复、回前台）与前置条件
 * （明确离线与后台时不重试、闸门待恢复才执行）必须逐条可断言，
 * 页面接线只用 vue watch 把事件喂进 `offer()`。
 */
export interface RecoveryTrigger {
  /** 网络状态变化；返回是否真的触发了重拉。 */
  offer(status: NetworkStatus): boolean;
  /** 应用回前台；返回是否真的触发了重拉。 */
  offerForeground(): boolean;
}

export function createRecoveryTrigger(
  gate: RecoveryGate,
  retry: () => void,
  isForeground: () => boolean = () => true,
): RecoveryTrigger {
  function fire() {
    // 应用在后台时不重拉：前台恢复会再触发一次，避免后台浪费请求。
    if (!isForeground()) return false;
    return gate.trigger(retry);
  }
  let previous: NetworkStatus | null = null;
  return {
    offer(status) {
      const recovered = status === "online" && previous !== "online";
      previous = status;
      // 只在从“非在线”变为在线时触发，避免同一在线状态的其它变化重复重拉。
      return recovered ? fire() : false;
    },
    offerForeground: fire,
  };
}

export interface NetworkRecovery {
  /** 交给页面的控制器；控制器在失败/成功时标记闸门。 */
  gate: RecoveryGate;
  /**
   * 绑定重拉动作。
   *
   * 与 `gate` 分开暴露，是为了让页面按「先建闸门 → 再建控制器 → 再绑动作」
   * 的依赖顺序组织代码，避免回调里引用尚未声明的变量。
   */
  bind(retry: () => void): void;
}

/**
 * 页面级接入：把网络 store 与 app-lifecycle store 的变化喂给触发规则。
 *
 * 页面把 `gate` 交给对应控制器（discovery / detail / favorites），
 * 控制器在网络失败时 `markFailed()`、成功或取消时 `markRecovered()`。
 */
export function useNetworkRecovery(): NetworkRecovery {
  const gate = createRecoveryGate();
  const network = useNetworkStore();
  const app = useAppLifecycleStore();
  let trigger: RecoveryTrigger | null = null;
  const pending: (() => boolean)[] = [];

  const stopNetwork = watch(
    () => network.status,
    (status) => {
      if (trigger) trigger.offer(status);
      else pending.push(() => trigger?.offer(status) ?? false);
    },
  );
  const stopForeground = watch(
    () => app.foreground,
    (foreground) => {
      if (!foreground) return;
      if (trigger) trigger.offerForeground();
      else pending.push(() => trigger?.offerForeground() ?? false);
    },
  );
  onScopeDispose(() => {
    stopNetwork();
    stopForeground();
  });

  return {
    gate,
    bind(retry) {
      trigger = createRecoveryTrigger(gate, retry, () => app.foreground);
      // 绑定前收到的联网/回前台事件补一次判定，不丢「页面刚挂载就恢复联网」的场景。
      for (const replay of pending.splice(0)) replay();
    },
  };
}
