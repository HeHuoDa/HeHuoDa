/**
 * 页面级弹窗栈。
 *
 * `FormDialog` 打开时注册自身，关闭或卸载时注销；Android 硬件返回键
 * （`navigation/android-back.ts`）与页面级 `onBackPress` 都通过这里
 * 判断「是否要先关弹窗」。`saving` 期间整体阻止关闭，避免请求在途时
 * 弹窗消失、草稿与错误提示无处落。
 */

export interface DialogEntry {
  /** 便于诊断的标识（当前用组件 id）。 */
  id: string;
  /** 关闭回调：由弹窗自己决定如何通知父层取消。 */
  close(): void;
  /** 是否正在保存；默认视为不可关闭。 */
  saving(): boolean;
}

export interface DialogStack {
  /** 注册弹窗，返回注销函数（幂等）。 */
  register(entry: DialogEntry): () => void;
  /** 最上层弹窗；没有时为 null。 */
  top(): DialogEntry | null;
  size(): number;
  /** 是否有任何弹窗（含保存中的）。 */
  has(): boolean;
  /** 关闭最上层；`saving` 时返回 blocked，不关闭。 */
  closeTop(): "closed" | "blocked" | "empty";
}

export function createDialogStack(): DialogStack {
  const entries: DialogEntry[] = [];
  return {
    register(entry) {
      entries.push(entry);
      return () => {
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },
    top: () => entries[entries.length - 1] ?? null,
    size: () => entries.length,
    has: () => entries.length > 0,
    closeTop() {
      const entry = entries[entries.length - 1];
      if (!entry) return "empty";
      if (entry.saving()) return "blocked";
      entry.close();
      return "closed";
    },
  };
}

/** 进程内唯一弹窗栈：页面级返回处理与所有 FormDialog 共用同一份注册表。 */
export const dialogStack = createDialogStack();
