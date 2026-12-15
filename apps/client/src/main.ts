import { createApp } from "vue";
import { createPinia } from "pinia";
import { RouterView } from "vue-router";
import { createClientRouter } from "./router";
import "./style.css";

createApp(RouterView)
  .use(createPinia())
  .use(createClientRouter())
  .mount("#app");
