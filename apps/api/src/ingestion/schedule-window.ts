export const INGESTION_SCHEDULE_HOUR = 12;

/** 北京时间以 UTC+8 计算，调度与持久网络预算共用同一时隙。 */
export function scheduledWindow(now: Date) {
  const dayMs = 24 * 60 * 60 * 1000;
  const offsetMs = (INGESTION_SCHEDULE_HOUR - 8) * 60 * 60 * 1000;
  const dueAt =
    Math.floor((now.getTime() - offsetMs) / dayMs) * dayMs + offsetMs;
  return { dueAt: new Date(dueAt), nextDueAt: new Date(dueAt + dayMs) };
}
