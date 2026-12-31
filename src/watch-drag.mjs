// 在可见行的中线之间确定插入位置，忽略正在移动的行。
export function insertionSlot(rows, moving, y) {
  let slot = 0;
  for (const row of rows) {
    if (row === moving) continue;
    const rect = row.getBoundingClientRect();
    if (y < (rect.top + rect.bottom) / 2) break;
    slot += 1;
  }
  return slot;
}

// 挂载一份列表级指针及键盘排序，交互期间保留原 DOM，放下时才提交移动操作。
export function mountWatchDrag(list, { canStart, onDrop, onCancel, announce }) {
  let drag;
  let frame;

  // 更新高亮和插入线，并在位置改变时播报目标序号。
  function mark(slot) {
    if (drag.anchor) delete drag.anchor.dataset.drop;
    drag.slot = slot;
    drag.anchor = drag.other[slot] ?? drag.other.at(-1);
    if (drag.anchor) drag.anchor.dataset.drop = slot < drag.other.length ? 'before' : 'after';
    announce(drag.handle.dataset.name + '，第 ' + (slot + 1) + ' 位，共 ' + drag.rows.length + ' 位。');
  }

  // 捕获开始时的稳定 ID 顺序；短按在移动阈值前松手不会提交排序。
  function start(handle, pointerId, y) {
    if (drag || !canStart() || !handle || handle.disabled) return false;
    const row = handle.parentElement;
    const rows = [...list.children];
    const index = rows.indexOf(row);
    if (index < 0 || rows.length < 2) return false;
    // 保留全部行的初始顺序，不直接重排 DOM 或重建正在被按住的按钮。
    const other = rows.filter((item) => item !== row);
    drag = { handle, row, rows, other, index, slot: index, pointerId, startY: y, y };
    if (pointerId == null) {
      row.dataset.dragging = 'true';
      handle.setAttribute('aria-pressed', 'true');
      mark(index);
    }
    return true;
  }

  // 清理指针捕获、滚动和标记；只在有效且确实换位时把变更交给持久化处理。
  function finish(commit) {
    if (!drag) return;
    const { anchor, handle, index, pointerId, row, rows, other, slot } = drag;
    drag = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (anchor) delete anchor.dataset.drop;
    delete row.dataset.dragging;
    handle.setAttribute('aria-pressed', 'false');
    if (pointerId != null && handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    announce('');
    if (commit && slot !== index) {
      const base = rows.map((item) => item.dataset.symbol); // 供 Worker 检查开始之后是否有其他自选变更。
      onDrop({ base, symbol: row.dataset.symbol, before: other[slot]?.dataset.symbol ?? null });
    } else {
      onCancel();
    }
  }

  // 指针靠近可见列表边缘时继续滚动；内层已到头时可接着滚动窄面板的页面。
  function scrollFrame() {
    if (!drag) return;
    const rect = list.getBoundingClientRect();
    const viewport = document.documentElement.clientHeight;
    const top = Math.max(0, rect.top);
    const bottom = Math.min(viewport, rect.bottom);
    const edge = Math.min(32, (bottom - top) / 3);
    const y = drag.y;
    if (edge > 0 && (y < top + edge || y > bottom - edge)) {
      const speed = y < top + edge ? -12 : 12;
      const before = list.scrollTop;
      list.scrollTop += speed;
      const page = document.scrollingElement;
      if (page && list.scrollTop === before && (y < 32 || y > viewport - 32)) page.scrollTop += speed;
    }
    const slot = insertionSlot(drag.rows, drag.row, y);
    if (slot !== drag.slot) mark(slot);
    frame = requestAnimationFrame(scrollFrame);
  }

  // 仅在主键从排序手柄按下时启动排序；行情行和删除按钮仍处理各自的点击。
  function pointerDown(event) {
    const handle = event.target.closest?.('.reorder');
    if (event.button !== 0 || !event.isPrimary || !start(handle, event.pointerId, event.clientY)) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
  }

  // 避免短按或小幅抖动改变顺序；超过阈值后立即展示行状态并支持自动滚动。
  function pointerMove(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.y = event.clientY;
    if (frame === undefined) {
      if (Math.abs(drag.y - drag.startY) < 5) return;
      drag.row.dataset.dragging = 'true';
      mark(insertionSlot(drag.rows, drag.row, drag.y));
      frame = requestAnimationFrame(scrollFrame);
    } else {
      const slot = insertionSlot(drag.rows, drag.row, drag.y);
      if (slot !== drag.slot) mark(slot);
    }
  }

  // 松手采用最终指针坐标，处理快速拖放时最后一帧尚未绘出的情况。
  function pointerUp(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const moved = frame !== undefined || Math.abs(event.clientY - drag.startY) >= 5;
    if (moved) mark(insertionSlot(drag.rows, drag.row, event.clientY));
    finish(moved);
  }

  // 只在当前拖动的同一指针被系统取消或失去捕获时回到原顺序。
  function pointerCancel(event) {
    if (drag?.pointerId === event.pointerId) finish(false);
  }

  // 手柄支持空格或回车拿起及放下，方向键移动，Home 和 End 直接选择首尾位置。
  function keyDown(event) {
    const handle = event.target.closest?.('.reorder');
    if (!handle || (drag && (drag.pointerId != null || drag.handle !== handle))) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (drag) finish(true);
      else start(handle, null, 0);
      return;
    }
    if (!drag) return;
    const last = drag.rows.length - 1;
    const slots = { ArrowUp: Math.max(0, drag.slot - 1), ArrowDown: Math.min(last, drag.slot + 1), Home: 0, End: last };
    if (!Object.hasOwn(slots, event.key)) return;
    event.preventDefault();
    mark(slots[event.key]);
    drag.anchor?.scrollIntoView({ block: 'nearest' });
  }

  // Escape 同时取消鼠标和键盘排序，阻止该按键落到其他交互。
  function escape(event) {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }

  // 键盘焦点离开被拿起的手柄时放弃未提交的顺序。
  function focusOut(event) {
    if (drag && drag.pointerId == null && drag.handle === event.target) finish(false);
  }

  // 插件切到后台时撤销拖动并停止自动滚动。
  function hidden() {
    if (document.hidden) finish(false);
  }

  list.addEventListener('pointerdown', pointerDown);
  list.addEventListener('pointermove', pointerMove);
  list.addEventListener('pointerup', pointerUp);
  list.addEventListener('pointercancel', pointerCancel);
  list.addEventListener('lostpointercapture', pointerCancel);
  list.addEventListener('keydown', keyDown);
  list.addEventListener('focusout', focusOut);
  document.addEventListener('keydown', escape, true);
  document.addEventListener('visibilitychange', hidden);
  return {
    // 行情到达时由面板检查是否应该暂缓替换整行。
    active() { return Boolean(drag); }
  };
}
