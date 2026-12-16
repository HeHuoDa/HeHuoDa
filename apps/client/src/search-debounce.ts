/**
 * 关键词输入防抖与中文 IME 组字协调。
 */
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
        cancel();
        if (committed) onSearch("");
        return;
      }
      schedule();
    },
    sync(next: string) {
      value = next;
      cancel();
    },
    compositionStart() {
      composing = true;
      cancel();
    },
    compositionEnd(next?: string) {
      composing = false;
      if (typeof next === "string") value = next;
      schedule();
    },
    keydown(event: KeyboardEvent) {
      if (event.key !== "Enter") return;
      if (event.isComposing || event.keyCode === 229 || composing) return;
      event.preventDefault();
      submit(value);
    },
    submit,
    dispose: cancel,
  };
}
