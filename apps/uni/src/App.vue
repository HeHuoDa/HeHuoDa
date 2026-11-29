<script setup lang="ts">
import { onLaunch, onShow, onHide } from "@dcloudio/uni-app";
import { getCurrentInstance } from "vue";
import { installH5Router } from "./navigation/h5-router";
import { refreshSafeAreaBottom } from "./styles/safe-area";
import "./app.css";
import { useSessionStore } from "./stores/session";
import { useAppLifecycleStore } from "./stores/app-lifecycle";
import { useAuthStore } from "./stores/auth";
import { useNetworkStore } from "./stores/network";
const instance = getCurrentInstance();

onLaunch(() => {
  useSessionStore();
  // 冷启动与回前台都刷新一次底部安全区读数；页面根节点通过
  // `styles/safe-area.ts` 的 `useSafeAreaStyle()` 消费它。
  refreshSafeAreaBottom();
  // 冷启动只持有刷新凭据恢复平台会话；没有凭据时保持匿名，不影响公开浏览。
  // 网络状态必须先同步：明确无网时 restore() 会跳过请求并保留本地凭据。
  const network = useNetworkStore();
  const auth = useAuthStore();
  void auth.restore();
  // 离线跳过的那次恢复在联网后补做一次；已就绪的会话不受影响。
  network.onChange((status) => {
    if (status === "online") void auth.resumeRestore();
  });
  // #ifdef H5
  installH5Router(instance!.appContext.config.globalProperties.$router);
  // #endif
});
onShow(() => {
  // 先处理本地会话到期，再恢复页面请求和时钟。
  // 站内通知随组队一并暂缓，M1 没有需要刷新的会话通知事件。
  const network = useNetworkStore();
  network.refresh();
  const auth = useAuthStore();
  auth.expireIfNeeded();
  // 回前台时补做被离线跳过的冷启动恢复；已登录时内部直接跳过。
  void auth.resumeRestore();
  refreshSafeAreaBottom();
  useAppLifecycleStore().show();
});
onHide(() => useAppLifecycleStore().hide());
</script>
