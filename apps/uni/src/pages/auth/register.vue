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
 * 注册页：不开放单独注册；H5 与 Android 直接进入学校统一身份认证统一登录流程（首次登录自动建号）。
 */
const returnTo = ref("");

onLoad((query) => {
  returnTo.value = parseSingleParam(pageRouteQuery(query ?? {}).returnTo).value;
});
</script>

<template>
  <AuthBrandLayout>
    <SchoolLoginPanel entry="register" :return-to="returnTo" />
  </AuthBrandLayout>
</template>
