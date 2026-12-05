/**
 * 首页搜索的防抖与输入法协调：输入停顿 280ms 后自动筛选；中文输入法选词期间
 * 不提交，避开 `isComposing` / `keyCode 229` 的回车；清空已生效的关键词立即恢复列表。
 */
export interface SearchKeydownEvent {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  preventDefault?: () => void;
}
export function createSearchScheduler(
  onSearch: (value: string) => void,
  delay = 280,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  let value = "";
  function cancel() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }
  function schedule() {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      onSearch(value);
    }, delay);
  }
  function submit(next: string) {
    value = next;
    cancel();
    onSearch(value);
  }
  return {
    /**
     * 搜索输入。外部重置输入框（例如页面级重置）直接改绑定的 `search` 时不经过这里，
     * 因此每次输入同步记录最新输入值，外部重置后旧计时器提交的是被覆盖后的空值或新值。
     */
    input(next: string, committed: string) {
      value = next;
      if (composing) return;
      if (!next) {
        // 删空：有已生效关键词就立即恢复列表，否则只需丢弃待执行的搜索。
        cancel();
        if (committed) onSearch("");
        return;
      }
      schedule();
    },
    /**
     * 外部重置输入框（页面级重置、地址回填等）。只记录新值与丢弃待执行的搜索，
     * 避免旧计时器稍后把已清空的输入覆盖回旧关键词。是否需要发起搜索由调用方决定。
     */
    sync(next: string) {
      value = next;
      cancel();
    },
    compositionStart() {
      composing = true;
      cancel();
    },
    compositionEnd() {
      composing = false;
      schedule();
    },
    keydown(event: SearchKeydownEvent) {
      if (event.key !== "Enter") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault?.();
      submit(value);
    },
    submit,
    dispose: cancel,
  };
}
