/**
 * 错误态反馈：区分「明确离线」与「请求失败 / 超时」（#220 契约 4）。
 *
 * Issue #220 要求两种情况的反馈必须不同：
 * - 设备确实没有网络时，用户做什么都没用，应说明「恢复联网后自动重试」；
 * - 有网但服务端报错或超时，问题不在用户网络，应给出请求编号并引导重试。
 *
 * 把它们混成一句「加载失败」会让用户误判原因。判定是纯函数，
 * 页面只负责把 `useNetworkStore().offline` 与控制器错误一起传进来。
 */

/** 明确离线时的提示：强调无需手动重试。 */
export const OFFLINE_HINT = "当前设备未连接网络，恢复联网后将自动重试。";

/** 明确离线时错误区的主标题。 */
export const OFFLINE_TITLE = "设备未连接网络";

export interface FailureHintInput {
  /** 设备当前是否明确离线（`networkType === "none"`）。 */
  offline: boolean;
  /** 控制器给出的原始错误文案。 */
  error: string;
}

export interface FailureHint {
  /** 错误区标题。 */
  title: string;
  /** 正文说明。 */
  message: string;
  /** 是否展示「重试加载」按钮。 */
  retryable: boolean;
  /** 是否展示请求编号（离线时请求根本没发出去，没有编号可看）。 */
  showRequestId: boolean;
}

export function failureHint(input: FailureHintInput): FailureHint {
  if (input.offline)
    return {
      title: OFFLINE_TITLE,
      message: OFFLINE_HINT,
      // 离线时重试必然失败，按钮留给联网后；自动重拉已由 recovery 负责。
      retryable: false,
      showRequestId: false,
    };
  return {
    title: "加载失败",
    message: input.error,
    retryable: true,
    showRequestId: true,
  };
}
