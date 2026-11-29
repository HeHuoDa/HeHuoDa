import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Android 内置 `<web-view>` 的原生端口契约（#220 缺陷 2 与缺陷 3）。
 *
 * 两个曾经写错的原生接口：
 * - `overrideUrlLoading` **不看回调返回值**，是否放行只由 `mode` + `match`
 *   决定。要“只放行 https”，必须 `mode: "allow"` + `match: "^https://"`；
 *   用 `mode: "reject", match: ".*"` 会把合法 https 子页也全部拦死。
 * - `canBack(queryCallback)` 是**异步回调**接口，同步读返回值恒为 `false`。
 *
 * 真机回调时序与各 ROM 差异归 #226，但传参形状与判定分支必须在这里锁住。
 */
const mod = await import("../src/source/webview-android.ts");

/** 安装一个记录调用的 `plus.webview` / `plus.runtime` 假实现。 */
function installFakePlus(options = {}) {
  const calls = { override: [], back: 0, openURL: [], canBack: [] };
  const child = {
    canBack(callback) {
      calls.canBack.push(true);
      callback(options.canBackResult ?? { canBack: false });
    },
    back() {
      calls.back += 1;
    },
    overrideUrlLoading(opts, callback) {
      calls.override.push({ opts, callback });
    },
  };
  const state = { children: options.children ?? [child] };
  globalThis.plus = {
    webview: {
      currentWebview: () => ({ children: () => state.children }),
    },
    runtime: {
      openURL(url, fail) {
        calls.openURL.push(url);
        if (options.failOpenURL) fail?.();
      },
    },
  };
  return { calls, child, state };
}

function withFakePlus(options, run) {
  const previous = globalThis.plus;
  const fake = installFakePlus(options);
  try {
    return run(fake);
  } finally {
    if (previous === undefined) delete globalThis.plus;
    else globalThis.plus = previous;
  }
}

test("子跳转拦截用 allow + ^https://，不用 reject .*（否则合法子页也被拦死）", () => {
  withFakePlus({}, ({ calls }) => {
    const ports = mod.createAndroidWebViewPorts();
    const blocked = [];
    const detach = ports.intercept((url) => blocked.push(url));
    assert.ok(detach, "有子窗口时应返回取消函数");

    assert.equal(calls.override.length, 1);
    const { opts, callback } = calls.override[0];
    assert.equal(opts.mode, "allow", "必须是 allow 模式");
    assert.equal(opts.match, mod.ALLOW_HTTPS_PATTERN);
    assert.equal(opts.match, "^https://");
    assert.equal(opts.effect, "instant");
    assert.equal(opts.exclude, "none");

    // 原生层拦下非 https 后触发回调：应把被拦地址交给页面提示。
    callback({ url: "http://news.example.edu.cn/a" });
    callback("intent://scan/#Intent;scheme=zxing;end");
    assert.deepEqual(blocked, [
      "http://news.example.edu.cn/a",
      "intent://scan/#Intent;scheme=zxing;end",
    ]);

    // 回调返回值不参与放行判定：即使返回 true 也不代表 https 子页会被拦死。
    const verdict = callback({ url: "https://news.example.edu.cn/b" });
    assert.equal(verdict, undefined, "回调不应靠返回值控制放行");
  });
});

test("取消拦截恢复为允许全部 URL，不影响页面关闭", () => {
  withFakePlus({}, ({ calls }) => {
    const ports = mod.createAndroidWebViewPorts();
    const detach = ports.intercept(() => {});
    detach();
    assert.equal(calls.override.length, 2);
    assert.deepEqual(calls.override[1].opts, { mode: "allow", match: ".*" });
  });
});

test("子窗口未就绪时 intercept 返回 null，交给页面重试", () => {
  withFakePlus({ children: [] }, ({ calls }) => {
    const ports = mod.createAndroidWebViewPorts();
    assert.equal(
      ports.intercept(() => {}),
      null,
    );
    assert.equal(calls.override.length, 0, "无子窗口时不应调用原生接口");
  });
});

test("canGoBack 通过异步回调返回结果，同步不返回布尔", () => {
  withFakePlus({ canBackResult: { canBack: true } }, ({ calls }) => {
    const ports = mod.createAndroidWebViewPorts();
    const results = [];
    const returned = ports.canGoBack((canBack) => results.push(canBack));
    assert.equal(returned, undefined, "异步接口不应有同步返回值");
    assert.deepEqual(results, [true], "回调应收到 canBack: true");
    assert.equal(calls.canBack.length, 1);
  });

  // 原生返回布尔而非对象时也要正确解析。
  withFakePlus({ canBackResult: true }, () => {
    const ports = mod.createAndroidWebViewPorts();
    const results = [];
    ports.canGoBack((canBack) => results.push(canBack));
    assert.deepEqual(results, [true]);
  });

  // 无子窗口：立即回调 false，让页面走关页分支。
  withFakePlus({ children: [] }, () => {
    const ports = mod.createAndroidWebViewPorts();
    const results = [];
    ports.canGoBack((canBack) => results.push(canBack));
    assert.deepEqual(results, [false]);
  });
});

test("interceptWithRetry 在子窗口稍后就绪时最终绑定成功", async () => {
  const previous = globalThis.plus;
  const calls = { override: [] };
  let children = [];
  const child = {
    overrideUrlLoading(opts) {
      calls.override.push(opts);
    },
  };
  globalThis.plus = {
    webview: { currentWebview: () => ({ children: () => children }) },
    runtime: { openURL() {} },
  };
  try {
    const ports = mod.createAndroidWebViewPorts();
    const detach = mod.interceptWithRetry(ports, () => {}, {
      attempts: 3,
      intervalMs: 1,
    });
    assert.equal(calls.override.length, 0, "首轮子窗口为空，尚未注册");

    // 子窗口在重试窗口内出现。
    children = [child];
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(calls.override.length, 1, "重试后应完成注册");
    assert.equal(calls.override[0].mode, "allow");
    detach();
  } finally {
    if (previous === undefined) delete globalThis.plus;
    else globalThis.plus = previous;
  }
});

test("interceptWithRetry 轮次用尽后放弃，且取消函数始终安全", async () => {
  withFakePlus({ children: [] }, ({ calls }) => {
    const ports = mod.createAndroidWebViewPorts();
    const detach = mod.interceptWithRetry(ports, () => {}, {
      attempts: 1,
      intervalMs: 1,
    });
    // 立即取消：不应再注册，也不应抛错。
    detach();
    assert.equal(calls.override.length, 0);
  });
});

test("系统浏览器打开失败通过 Promise 返回 false，不抛给页面", async () => {
  const previous = globalThis.plus;
  globalThis.plus = {
    runtime: {
      openURL(_url, fail) {
        fail?.();
      },
    },
  };
  try {
    const ports = mod.createAndroidWebViewPorts();
    assert.equal(await ports.openUrl("https://news.example.edu.cn/a"), false);
  } finally {
    if (previous === undefined) delete globalThis.plus;
    else globalThis.plus = previous;
  }
});
