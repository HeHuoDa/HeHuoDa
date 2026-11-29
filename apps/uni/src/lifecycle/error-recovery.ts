import { RequestError } from "../api/http.ts";

/**
 * 网络错误态的恢复闸门。
 *
 * 页面的自动重拉必须是“一次、只对错误态”：用户正在正常浏览时联网抖动或
 * 切回前台不得重刷已就绪的内容。因此控制器在失败时标记待恢复，成功或取消时清除，
 * 由联网/回前台事件统一调用 `trigger()`，由闸门保证最多触发一次。
 */

/** 只有网络类失败（连接失败、超时）才值得自动重拉；4xx/5xx 与服务异常不重试。 */
export function isNetworkFailure(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.kind === "network" || error.kind === "timeout")
  );
}

export interface RecoveryGate {
  /** 请求以网络错误结束时标记待恢复。 */
  markFailed(): void;
  /** 请求成功、被取消或页面离开时清除待恢复。 */
  markRecovered(): void;
  /** 当前是否处于待恢复的网络错误态。 */
  pending(): boolean;
  /** 仅当待恢复时执行一次静默重拉；返回是否真的触发。 */
  trigger(run: () => void): boolean;
}

export function createRecoveryGate(): RecoveryGate {
  let armed = false;
  return {
    markFailed() {
      armed = true;
    },
    markRecovered() {
      armed = false;
    },
    pending: () => armed,
    trigger(run) {
      if (!armed) return false;
      armed = false;
      run();
      return true;
    },
  };
}
