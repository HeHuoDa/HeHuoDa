import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

export const JOURNAL_FILE = "maintenance.json";

const JOURNAL_PHASES = ["started", "stage1-verified", "rollback-started"];

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readJournal(journalPath) {
  if (!existsSync(journalPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(journalPath, "utf8"));
  } catch (error) {
    throw new Error(
      "Corrupt maintenance journal (maintenance.json); inspect host state before rollback",
      { cause: error },
    );
  }
  if (
    !isPlainObject(parsed) ||
    !JOURNAL_PHASES.includes(parsed.phase) ||
    typeof parsed.priorSha !== "string" ||
    typeof parsed.priorHash !== "string"
  ) {
    throw new Error(
      "Malformed maintenance journal (maintenance.json); inspect host state before rollback",
    );
  }
  return parsed;
}

function isUsableMaintenanceId(value) {
  return typeof value === "string" && value.length > 0;
}

/**
 * 维护操作 ID 必须是非空字符串：`current.json` 与日志共用该 ID 对账，数值或空值
 * 会让 `reconcileJournal` 永久判为未提交，日志再也无法自动清理。
 */
export function requireMaintenanceId(value) {
  if (!isUsableMaintenanceId(value))
    throw new Error(
      "Maintenance journal requires a non-empty string maintenanceId; refusing to write an unreconcilable journal",
    );
  return value;
}

/** Only a non-empty string id can ever reconcile; anything else counts as missing. */
export function usableMaintenanceId(value) {
  return isUsableMaintenanceId(value) ? value : undefined;
}

export function removeJournalFile(journalPath) {
  rmSync(journalPath, { force: true });
}

export function writeAtomicJson(filePath, payload, operations = {}) {
  const write = operations.writeFileSync || writeFileSync;
  const rename = operations.renameSync || renameSync;
  // 不复用残留 tmp：`mode` 只对新建文件生效，先删除可保证 0600 按预期应用，
  // 也避免上一次写入的半截内容参与本次 rename。
  rmSync(`${filePath}.tmp`, { force: true });
  write(`${filePath}.tmp`, JSON.stringify(payload, null, 2) + "\n", {
    mode: 0o600,
  });
  rename(`${filePath}.tmp`, filePath);
}

export function writeJournal(journalPath, payload, operations = {}) {
  requireMaintenanceId(payload?.maintenanceId);
  writeAtomicJson(
    journalPath,
    { ...payload, updatedAt: new Date().toISOString() },
    operations,
  );
}

function readCurrentRecord(statePath) {
  if (!existsSync(statePath)) return undefined;
  try {
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * 持锁对账：日志记录的目标版本、配置指纹与维护操作 ID 都和 `current.json`
 * 完全一致时，才说明上次维护已原子提交状态、只剩删除日志一步被中断，此时清理
 * 残留日志放行后续流程。仅比较目标版本不够：回滚到与当前状态同 SHA、同配置指纹
 * 时提交前的 `rollback-started` 日志会被误判为已提交并删除，丢失恢复凭据。
 * 其余情况（未提交前中断、ID 缺失或类型不符、日志损坏、目标不匹配）一律保留日志，
 * 由调用方拒绝常规流程或按既定恢复流程处理。
 */
export function reconcileJournal(statePath, journalPath) {
  if (!existsSync(journalPath)) return { committed: false, pending: false };
  let journal;
  try {
    journal = readJournal(journalPath);
  } catch {
    // 损坏日志按未提交处理：拒绝常规流程，恢复只能靠人工核验后按日志内容处理。
    return { committed: false, pending: true };
  }
  const record = readCurrentRecord(statePath);
  const journalId = usableMaintenanceId(journal.maintenanceId);
  const recordId = usableMaintenanceId(record?.maintenanceId);
  const committed =
    typeof journal.targetSha === "string" &&
    typeof journal.targetHash === "string" &&
    journalId !== undefined &&
    typeof record?.sha === "string" &&
    typeof record?.configurationHash === "string" &&
    recordId !== undefined &&
    journal.targetSha === record.sha &&
    journal.targetHash === record.configurationHash &&
    journalId === recordId;
  if (!committed) return { committed: false, pending: true };
  removeJournalFile(journalPath);
  return { committed: true, pending: false };
}
