<script setup lang="ts">
import { onBackPress } from "@dcloudio/uni-app";
import TeamsUnavailable from "../../components/TeamsUnavailable.vue";
import { useAndroidBack } from "../../navigation/use-android-back";

// Android 硬件返回键：弹窗 → 原生栈 → 主 Tab。
useAndroidBack(onBackPress);
</script>

<template>
  <TeamsUnavailable tab />
</template>
