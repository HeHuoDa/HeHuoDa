import { createAuthApi } from "./auth-client.ts";
import { authedHttp, http } from "./client.ts";

const platformFlags = { h5: false };
// #ifdef H5
platformFlags.h5 = true;
// #endif

function isH5Runtime(): boolean {
  try {
    const name = (
      uni.getSystemInfoSync() as { uniPlatform?: unknown } | undefined
    )?.uniPlatform;
    if (typeof name === "string" && name && name !== "web") return false;
  } catch {
    /* 忽略未注入 uni 的测试环境 */
  }
  return platformFlags.h5;
}

export const authApi = createAuthApi(http, authedHttp, {
  h5: isH5Runtime,
});
