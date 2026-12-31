// Orca 调用和事件有消息大小上限，分段传输大自选；这不是自选或行情供应商的数量上限。
export const WATCH_PAGE_SIZE = 128;

// 分段返回同一保存版本的自选；小名单继续保持原有回执格式。
export function watchPage(current, offset = 0) {
  if (current.watch.length <= WATCH_PAGE_SIZE && !offset) return current;
  const end = offset + WATCH_PAGE_SIZE;
  return { ...current, watch: current.watch.slice(offset, end), next: end < current.watch.length ? end : null };
}
