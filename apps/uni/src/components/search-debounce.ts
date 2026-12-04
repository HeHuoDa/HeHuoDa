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
