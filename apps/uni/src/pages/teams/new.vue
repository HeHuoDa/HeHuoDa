<script setup lang="ts">
import { onBackPress } from "@dcloudio/uni-app";
// 旧 /teams/new 直达路径继续可用，但不再提供招募表单。
import TeamsUnavailable from "../../components/TeamsUnavailable.vue";
import { useAndroidBack } from "../../navigation/use-android-back";

// Android 硬件返回键：弹窗 → 原生栈 → 主 Tab。
useAndroidBack(onBackPress);
</script>

<template>
  <TeamsUnavailable />
</template>
