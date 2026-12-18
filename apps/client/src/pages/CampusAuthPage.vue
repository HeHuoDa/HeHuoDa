<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import AuthBrandShell from "../components/AuthBrandShell.vue";
import SchoolLoginForm from "../components/SchoolLoginForm.vue";

const route = useRoute();
const returnTo = computed(() =>
  typeof route.query.returnTo === "string" ? route.query.returnTo : "",
);
</script>

<template>
  <AuthBrandShell title="统一身份认证" :return-to="returnTo">
    <SchoolLoginForm entry="campus" :return-to="returnTo" />
  </AuthBrandShell>
</template>
