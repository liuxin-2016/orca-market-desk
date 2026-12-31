import { gzipSync, gunzipSync } from 'node:zlib';

const daily = 24 * 60 * 60 * 1000;
const initialRetry = 5 * 60 * 1000;
const maximumRetry = 4 * 60 * 60 * 1000;
const maxSnapshotBytes = 3 * 1024 * 1024;

// 忽略清理或状态通知失败，原始错误由主流程处理，供应商正文不会进入回执。
function ignoreFailure() {}

// 把缓存快照压缩上限和解压上限同时固定，坏缓存回退到基础目录并等待重新下载。
function restore(saved, now, validateRows, stampCount, defaultSource) {
  if (!saved || !Array.isArray(saved.stamps) || saved.stamps.length !== stampCount || !Number.isFinite(saved.written) ||
      !saved.stamps.every(validStamp) || typeof saved.body !== 'string' || saved.body.length > maxSnapshotBytes) return null;
  try {
    const rows = JSON.parse(gunzipSync(Buffer.from(saved.body, 'base64'), { maxOutputLength: maxSnapshotBytes }));
    if (saved.written > now + daily || !Array.isArray(rows) || rows.length !== saved.count || !validateRows(rows)) return null;
    const source = typeof saved.source === 'string' ? saved.source : defaultSource;
    return { rows, stamps: saved.stamps, written: saved.written, source };
  } catch { return null; }
}

// 在恢复缓存时过滤无法表示交易日期的内部时间戳。
function validStamp(stamp) {
  return Number.isFinite(stamp) && stamp >= Date.UTC(2020, 0, 1);
}

// 将已验证目录状态转换为小回执；包含日期和状态，目录正文只驻留在 worker。
function statusOf(snapshot, task, now, seed) {
  return {
    official: Boolean(snapshot), count: snapshot?.rows.length ?? seed.length, updatedAt: snapshot?.written ?? null,
    sourceDate: snapshot ? new Date(snapshot.stamps.length ? Math.min(...snapshot.stamps) : snapshot.written).toISOString().slice(0, 10) : null,
    ...(snapshot?.source ? { source: snapshot.source } : {}),
    state: task.running ? 'updating' : task.failures ? snapshot ? 'cached' : 'unavailable' :
      !snapshot ? 'seed' : task.nextAt <= now ? 'stale' : 'ready'
  };
}

// 管理单个市场的持久快照和每日刷新；市场适配器负责验证来源格式与覆盖。
export function createCachedDirectory(storage, { market, seed, aliases, validateRows, load, stampCount = 0,
  defaultSource, now = Date.now, notify = ignoreFailure }) {
  const inventoryKey = market + '-directory-v1';
  const scheduleKey = market + '-directory-schedule-v1';
  const task = { failures: 0, nextAt: 0, running: null };
  let snapshot;
  let loaded;
  let timer;
  let stopped = false;
  const abort = new AbortController();

  // 首次恢复成功目录与退避计划；独立记录过期时立即按当前时钟重新判断。
  async function init() {
    const saved = await storage.get(inventoryKey).catch(ignoreFailure);
    const schedule = await storage.get(scheduleKey).catch(ignoreFailure);
    const time = now();
    snapshot = restore(saved, time, validateRows, stampCount, defaultSource);
    if (schedule && Number.isFinite(schedule.nextAt) && schedule.nextAt <= time + daily &&
        Number.isInteger(schedule.failures) && schedule.failures >= 0 && schedule.failures <= 12) {
      if (snapshot || schedule.failures) {
        task.failures = schedule.failures;
        task.nextAt = schedule.nextAt;
      }
    }
    if (snapshot && !task.nextAt && snapshot.written <= time) task.nextAt = snapshot.written + daily;
  }

  // 重用内存快照，启动时最多读取一次 Orca 私有存储。
  async function read() {
    loaded ??= init();
    await loaded;
    return { rows: snapshot?.rows ?? seed, aliases, status: statusOf(snapshot, task, now(), seed) };
  }

  // 在私有存储成功写入之后才更新索引可见的版本；坏数据、空间不足或重载不会覆盖旧快照。
  async function commit({ rows, stamps = [], source = defaultSource }) {
    if (!validateRows(rows) || rows.length < (snapshot?.rows.length ?? 0) * 0.8 ||
        stamps.length !== stampCount || !stamps.every(validStamp)) throw new Error('directory_incomplete');
    const json = JSON.stringify(rows);
    if (Buffer.byteLength(json) > maxSnapshotBytes) throw new Error('directory_size');
    const written = now();
    const body = gzipSync(json).toString('base64');
    abort.signal.throwIfAborted();
    await storage.set(inventoryKey, { body, count: rows.length, written, stamps, source });
    snapshot = { rows, written, stamps, source };
  }

  // 保存下次刷新计划；失败指数退避，持久化后重启也不会连续请求同一供应商。
  async function attempt() {
    try {
      const next = await load({ signal: abort.signal, previous: snapshot, now: now() });
      if (next) await commit(next);
      task.failures = 0;
      task.nextAt = now() + daily;
    } catch {
      if (stopped) return;
      task.failures = Math.min(12, task.failures + 1);
      task.nextAt = now() + Math.min(maximumRetry, initialRetry * 2 ** (task.failures - 1));
    }
    if (!stopped) await storage.set(scheduleKey, { failures: task.failures, nextAt: task.nextAt }).catch(ignoreFailure);
  }

  // 自动刷新用可取消的一次性定时器；未打开过面板时，测试与空闲 worker 不发起下载。
  function arm() {
    clearTimeout(timer);
    if (stopped) return;
    // 每次在实际触发时重新判断是否到期，避免系统睡眠或时间调整造成重复刷新。
    timer = setTimeout(onDue, Math.max(100, task.nextAt - now()));
    timer.unref?.();
  }

  // 定时任务失败时由 attempt 处理状态，避免未处理的 Promise 中断 worker。
  function onDue() { void run().catch(ignoreFailure); }

  // 合并并发刷新并通知打开的面板；成功、失败与重启使用同一份计划。
  async function run() {
    await read();
    if (task.running) {
      await task.running;
      return statusOf(snapshot, task, now(), seed);
    }
    if (stopped) return statusOf(snapshot, task, now(), seed);
    if (task.nextAt > now()) {
      arm();
      return statusOf(snapshot, task, now(), seed);
    }
    task.running = attempt();
    try { await task.running; } finally { task.running = null; }
    arm();
    const status = statusOf(snapshot, task, now(), seed);
    if (!stopped) {
      try { await notify(status); } catch {}
    }
    return status;
  }

  // 面板启动时尽快返回本地目录状态，后台刷新完成后另行通知。
  async function start() {
    await read();
    run().catch(ignoreFailure);
    return statusOf(snapshot, task.nextAt <= now() && !task.running ? { ...task, running: true } : task, now(), seed);
  }

  // worker 停止时取消后续定时器，正在下载的旧 worker 不再安排刷新。
  function stop() {
    stopped = true;
    abort.abort();
    clearTimeout(timer);
  }

  return { read, start, run, stop };
}
