import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTick } from "vue";
import { mount, textOf } from "./component-host.mjs";
import { dialogStack } from "../src/navigation/dialog-stack.ts";

/**
 * FormDialog 的弹窗栈注册（#220 契约 2）。
 *
 * 打开时注册、关闭/卸载时注销；`saving` 期间硬件返回键被拦下。
 * 用真实 SFC + 组件宿主替身执行，平台生命周期由宿主注入。
 */

function platform() {
  globalThis.__formPageHooks = [];
  globalThis.uni = {
    getWindowInfo: () => ({
      windowHeight: 700,
      safeAreaInsets: { top: 24, bottom: 34, left: 0, right: 0 },
    }),
    onWindowResize() {},
    offWindowResize() {},
    showToast() {},
  };
  return globalThis.uni;
}

const tick = async () => {
  await nextTick();
  await nextTick();
};

test("FormDialog 打开时注册到弹窗栈，关闭与卸载都会注销", async () => {
  platform();
  const props = { id: "profile-edit", open: true, title: "编辑资料" };
  let cancels = 0;
  const app = await mount(
    "../src/components/FormDialog.vue",
    { ...props, onCancel: () => cancels++ },
    "APP-PLUS",
  );
  try {
    await tick();
    assert.equal(dialogStack.has(), true);
    assert.equal(dialogStack.top()?.id, "profile-edit");

    // 硬件返回键 → 关闭弹窗 → 组件发出 cancel。
    assert.equal(dialogStack.closeTop(), "closed");
    assert.equal(cancels, 1);
    assert.equal(dialogStack.has(), true, "父层未收起前仍保持注册");

    app.render({ ...props, open: false });
    await tick();
    assert.equal(dialogStack.has(), false, "关闭后必须注销");
    assert.equal(
      app.find((node) => node.props.role === "dialog"),
      undefined,
    );
  } finally {
    app.unmount();
  }
  assert.equal(dialogStack.has(), false);
});

test("saving 期间硬件返回键被拦下，弹窗不关闭也不发 cancel", async () => {
  platform();
  const props = { id: "apply", open: true, title: "申请加入", saving: true };
  let cancels = 0;
  const app = await mount(
    "../src/components/FormDialog.vue",
    { ...props, onCancel: () => cancels++ },
    "APP-PLUS",
  );
  try {
    await tick();
    assert.equal(dialogStack.closeTop(), "blocked");
    assert.equal(cancels, 0);
    assert.ok(app.find((node) => node.props.role === "dialog"));

    // 取消按钮在 saving 期间同样不可用（防重复提交与误关）。
    app
      .find(
        (node) =>
          (node.type === "button" || node.props.role === "button") &&
          textOf(node).includes("取消并关闭"),
      )
      .props.onClick();
    await tick();
    assert.equal(cancels, 0);

    // 保存结束后返回键恢复正常关闭。
    app.render({ ...props, saving: false, onCancel: () => cancels++ });
    await tick();
    assert.equal(dialogStack.closeTop(), "closed");
    assert.equal(cancels, 1);
  } finally {
    app.unmount();
    delete globalThis.uni;
    delete globalThis.__formPageHooks;
  }
  assert.equal(dialogStack.has(), false);
});

test("页面隐藏时注销弹窗栈，避免返回键操作已离开页面的弹窗", async () => {
  platform();
  const app = await mount(
    "../src/components/FormDialog.vue",
    { id: "draft", open: true, title: "编辑资料" },
    "APP-PLUS",
  );
  try {
    await tick();
    assert.equal(dialogStack.has(), true);
    for (const callback of globalThis.__formPageHooks) callback();
    await tick();
    assert.equal(dialogStack.has(), false);
  } finally {
    app.unmount();
    delete globalThis.uni;
    delete globalThis.__formPageHooks;
  }
});
