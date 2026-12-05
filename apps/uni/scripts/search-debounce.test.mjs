import assert from "node:assert/strict";
import { test } from "node:test";
import { createSearchScheduler } from "../src/components/search-debounce.ts";

const enter = (extra = {}) => ({
  key: "Enter",
  preventDefault() {
    this.prevented = true;
  },
  ...extra,
});

test("输入后 280ms 只提交最后一次关键词，清空已提交关键词时立即搜索", (t) => {
  t.mock.timers.enable();
  const searches = [];
  const search = createSearchScheduler((value) => searches.push(value));
  search.input("春", "");
  search.input("春季", "");
  search.input("春季赛", "");
  t.mock.timers.tick(279);
  assert.deepEqual(searches, []);
  t.mock.timers.tick(1);
  assert.deepEqual(searches, ["春季赛"]);
  search.input("", "春季赛");
  assert.deepEqual(searches, ["春季赛", ""]);
  search.input("", "");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["春季赛", ""], "已为空时不再重复搜索");
});

test("中文输入法选词期间不触发搜索，选词结束后再防抖提交", (t) => {
  t.mock.timers.enable();
  const searches = [];
  const search = createSearchScheduler((value) => searches.push(value));
  search.input("z", "");
  search.compositionStart();
  t.mock.timers.tick(280);
  assert.deepEqual(searches, []);
  search.input("中", "");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, []);
  search.compositionEnd();
  search.input("中文", "");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["中文"]);
});

test("回车在选词期（isComposing 或 keyCode 229）被忽略，其余回车立即搜索", (t) => {
  t.mock.timers.enable();
  const searches = [];
  const search = createSearchScheduler((value) => searches.push(value));
  const composing = enter({ isComposing: true });
  search.keydown(composing);
  const legacy = enter({ keyCode: 229 });
  search.keydown(legacy);
  assert.equal(composing.prevented, undefined);
  assert.equal(legacy.prevented, undefined);
  search.input("大赛", "");
  const plain = enter({ isComposing: false });
  search.keydown(plain);
  assert.equal(plain.prevented, true);
  assert.deepEqual(searches, ["大赛"]);
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["大赛"], "立即搜索后不再重复提交");
  const other = { key: "a", preventDefault() {} };
  search.keydown(other);
  assert.deepEqual(searches, ["大赛"]);
});

test("外部重置输入框后，待执行的防抖不再把旧关键词回写", (t) => {
  t.mock.timers.enable();
  const searches = [];
  const search = createSearchScheduler((value) => searches.push(value));
  search.input("已完成词", "");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["已完成词"]);
  // 输入新词后 280ms 内被页面级重置清空：旧计时器不得再提交新词。
  search.input("待执行词", "已完成词");
  search.sync("");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["已完成词"], "重置后不应出现旧关键词请求");
  // 外部回填地址里的关键词也不应触发搜索，只影响下一次输入。
  search.sync("回填词");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["已完成词"]);
  search.input("下一词", "回填词");
  t.mock.timers.tick(280);
  assert.deepEqual(searches, ["已完成词", "下一词"]);
});

test("卸载时取消未执行的搜索", (t) => {
  t.mock.timers.enable();
  const searches = [];
  const search = createSearchScheduler((value) => searches.push(value));
  search.input("x", "");
  search.dispose();
  t.mock.timers.tick(280);
  assert.deepEqual(searches, []);
});
