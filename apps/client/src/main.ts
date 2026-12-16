import { createApp } from "vue";
import { createPinia } from "pinia";
import AppShell from "./AppShell.vue";
import { createClientRouter } from "./router";
import "./style.css";

createApp(AppShell)
  .use(createPinia())
  .use(createClientRouter())
  .mount("#app");
