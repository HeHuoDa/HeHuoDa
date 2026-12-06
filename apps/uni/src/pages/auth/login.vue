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
 * 登录页：H5 与 Android 统一接入四川农业大学统一身份认证登录。
 */
const returnTo = ref("");

onLoad((query) => {
  // 只接受平台内部页面；非法地址回退到“返回上一页”。
  returnTo.value = parseSingleParam(pageRouteQuery(query ?? {}).returnTo).value;
});
</script>

<template>
  <AuthBrandLayout>
    <SchoolLoginPanel entry="login" :return-to="returnTo" />
  </AuthBrandLayout>
</template>
