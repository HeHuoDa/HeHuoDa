<script setup lang="ts">
import { onBackPress } from "@dcloudio/uni-app";
// 旧 /teams/:id 直达路径继续可用，但不再读取或展示会话队伍数据。
import TeamsUnavailable from "../../components/TeamsUnavailable.vue";
import { useAndroidBack } from "../../navigation/use-android-back";

// Android 硬件返回键：弹窗 → 原生栈 → 主 Tab。
useAndroidBack(onBackPress);
</script>

<template>
  <TeamsUnavailable />
</template>
