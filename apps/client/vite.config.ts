import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { previewBase } from "./preview-base.ts";

export default defineConfig(({ mode }) => {
  const android = mode === "android";
  const proxy = {
    "/api/v1/": process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001",
  };
  return {
    plugins: [vue(), tailwindcss()],
    define:
      mode === "test"
        ? undefined
        : {
            "import.meta.env.VITE_PREVIEW_API_BASE": JSON.stringify(
              android ? previewBase(process.env.R1_TEST_API_BASE) : "",
            ),
          },
    server: { proxy },
    preview: { proxy },
    build: {
      outDir: android ? "dist/android" : "dist/h5",
      target: "chrome95",
      cssTarget: "chrome95",
    },
  };
});
