import { validateBuildSource } from "../../../deploy/build-source.mjs";
import { platformConfig } from "./platform-config.mjs";

export const androidReleaseEnv = {
  UNI_RELEASE: "true",
  UNI_ANDROID_PACKAGE_NAME: "hehuoda.app",
  VITE_API_BASE_URL: "https://hehuoda.xyz/api/v1",
  VITE_API_TIMEOUT_MS: "5000",
};

export function androidReleaseConfig(env) {
  const config = platformConfig({ ...androidReleaseEnv, ...env }, "app");
  if (
    !config.release ||
    config.packagename !== androidReleaseEnv.UNI_ANDROID_PACKAGE_NAME ||
    config.apiBaseUrl !== androidReleaseEnv.VITE_API_BASE_URL ||
    String(config.timeout) !== androidReleaseEnv.VITE_API_TIMEOUT_MS
  )
    throw new Error(
      "Android release requires the project's production package, API and timeout",
    );
  return config;
}

export function versionCode(value) {
  const text = String(value);
  const code = Number(text);
  if (!/^[1-9][0-9]{0,9}$/.test(text) || code > 2_100_000_000)
    throw new Error("Invalid Android versionCode");
  return code;
}

export function appVersion({ versionName, versionCode: code }) {
  if (
    typeof versionName !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(versionName)
  )
    throw new Error("Invalid Android versionName");
  return { versionName, versionCode: versionCode(code) };
}

export function androidBuildRecord(record) {
  const source = validateBuildSource(record);
  const version = appVersion(record);
  const config = androidReleaseConfig({
    UNI_ANDROID_PACKAGE_NAME: record.packageName,
    VITE_API_BASE_URL: record.apiBaseUrl,
    VITE_API_TIMEOUT_MS: record.apiTimeoutMs,
  });
  if (
    record.schemaVersion !== 1 ||
    record.platform !== "android" ||
    record.apiTimeoutMs !== config.timeout ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.buildId) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.buildTime) ||
    new Date(record.buildTime).toISOString() !== record.buildTime ||
    !/^v\d+\.\d+\.\d+$/.test(record.nodeVersion) ||
    !/^\d+\.\d+\.\d+$/.test(record.pnpmVersion) ||
    !/^\d+\.\d+\.\d+-\d+$/.test(record.compilerVersion)
  )
    throw new Error("Invalid Android build source record");
  return {
    schemaVersion: 1,
    platform: "android",
    ...source,
    ...version,
    packageName: config.packagename,
    apiBaseUrl: config.apiBaseUrl,
    apiTimeoutMs: config.timeout,
    buildId: record.buildId,
    buildTime: record.buildTime,
    nodeVersion: record.nodeVersion,
    pnpmVersion: record.pnpmVersion,
    compilerVersion: record.compilerVersion,
  };
}
