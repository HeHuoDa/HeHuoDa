<script setup lang="ts">
import { ref } from "vue";
import { onBackPress, onLoad } from "@dcloudio/uni-app";
import AuthBrandLayout from "../../layouts/AuthBrandLayout.vue";
import SchoolLoginPanel from "../../components/SchoolLoginPanel.vue";
import { pageRouteQuery } from "../../navigation/h5-address";
import { parseSingleParam } from "../../navigation/params";
import { useAndroidBack } from "../../navigation/use-android-back";

// Android 硬件返回键：弹窗 → 原生栈 → 主 Tab。
useAndroidBack(onBackPress);

/**
 * 统一身份认证入口：H5 与 Android 统一接入学校登录流程。
 */
const returnTo = ref("");

onLoad((query) => {
  returnTo.value = parseSingleParam(pageRouteQuery(query ?? {}).returnTo).value;
});
</script>

<template>
  <AuthBrandLayout>
    <SchoolLoginPanel entry="campus" :return-to="returnTo" />
  </AuthBrandLayout>
</template>
