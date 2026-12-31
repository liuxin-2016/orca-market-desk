// 绘制离散交易时段的阶梯线和时间轴，响应面板尺寸及 Orca 的主题变化。
export function mountChart(canvas, dateLabel, priceLabel, announcement, formatPrice) {
  const ctx = canvas.getContext('2d');
  let bars = [];
  let currency = '';
  let cursor = -1;
  let left = 9;
  let plotWidth = 0;

  // 设置横坐标，单条日线居中绘制，避免除以零。
  function x(index) {
    return left + (bars.length === 1 ? plotWidth / 2 : plotWidth * index / (bars.length - 1));
  }

  // 刷新光标的交易日期与实际收盘价，并按需播报键盘上的改变。
  function readout(announce = false) {
    const bar = bars[cursor < 0 ? bars.length - 1 : cursor];
    const date = bar?.date ?? '';
    const price = bar ? currency + ' ' + formatPrice(bar.close) : '';
    dateLabel.textContent = date;
    priceLabel.textContent = price;
    if (announce) announcement.textContent = date + ' 收盘价 ' + price;
  }

  // 绘制价格阶梯、轻量网格与光标；平盘和单点也有独立可见的图形范围。
  function draw() {
    if (!ctx || !bars.length || !canvas.clientWidth || !canvas.clientHeight) return;
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = Math.min(window.devicePixelRatio || 1, 3);
    const pixelsWide = Math.round(width * scale);
    const pixelsHigh = Math.round(height * scale);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const theme = getComputedStyle(canvas);
    const accent = theme.getPropertyValue('--chart').trim();
    const ink = theme.color;
    let min = bars[0].close;
    let max = min;
    for (const bar of bars) {
      min = Math.min(min, bar.close);
      max = Math.max(max, bar.close);
    }
    const padding = Math.max((max - min) * 0.13, max * 0.004);
    const lo = Math.max(0, min - padding);
    const hi = max + padding;
    const top = 11;
    const bottom = height - 23;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    const firstAxisLabel = formatPrice(hi);
    const axisSpace = Math.min(Math.round(width * .45), Math.max(49, ctx.measureText(firstAxisLabel).width + 13));
    left = 7;
    plotWidth = Math.max(1, width - left - axisSpace);
    const right = left + plotWidth;

    // 将价格映射到当前可见的纵轴范围。
    function y(value) {
      return bottom - (value - lo) * (bottom - top) / (hi - lo);
    }

    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 4; i += 1) {
      const guide = hi - i * (hi - lo) / 3;
      const ordinate = y(guide);
      ctx.globalAlpha = 0.16;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(left, ordinate);
      ctx.lineTo(right, ordinate);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.67;
      ctx.textAlign = 'left';
      ctx.fillText(formatPrice(guide), right + 6, ordinate, axisSpace - 9);
    }

    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.75;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.moveTo(x(0), y(bars[0].close));
    for (let i = 1; i < bars.length; i += 1) {
      ctx.lineTo(x(i), y(bars[i - 1].close));
      ctx.lineTo(x(i), y(bars[i].close));
    }
    ctx.stroke();

    const point = cursor < 0 ? bars.length - 1 : cursor;
    const focusX = x(point);
    const focusY = y(bars[point].close);
    if (cursor >= 0) {
      ctx.globalAlpha = 0.64;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(focusX, top);
      ctx.lineTo(focusX, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(focusX, focusY, cursor < 0 ? 2.7 : 3.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.68;
    ctx.textAlign = 'left';
    ctx.fillText(bars[0].date.slice(5), left, height - 8);
    if (bars.length > 1 && plotWidth > 64) {
      ctx.textAlign = 'right';
      ctx.fillText(bars.at(-1).date.slice(5), right, height - 8);
    }
    if (bars.length > 2 && plotWidth > 210) {
      const mid = Math.floor((bars.length - 1) / 2);
      ctx.textAlign = 'center';
      ctx.fillText(bars[mid].date.slice(5), x(mid), height - 8);
    }
    ctx.globalAlpha = 1;
  }

  // 随鼠标或触屏指针显示最近的实际交易记录。
  function point(event) {
    if (!bars.length || !plotWidth) return;
    const position = event.clientX - canvas.getBoundingClientRect().left - left;
    const next = Math.max(0, Math.min(bars.length - 1, Math.round(position / plotWidth * (bars.length - 1))));
    if (next === cursor) return;
    cursor = next;
    readout();
    draw();
  }

  // 指针离开或按 Escape 时恢复到最后一条真实记录。
  function reset() {
    cursor = -1;
    readout();
    draw();
  }

  // 响应图表焦点上的方向键和端点键，阻止这些键滚动整个面板。
  function navigate(event) {
    if (!bars.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
    if (event.key === 'Escape' && cursor < 0) return;
    event.preventDefault();
    if (event.key === 'Escape') {
      reset();
      readout(true);
      return;
    }
    const index = cursor < 0 ? bars.length - 1 : cursor;
    if (event.key === 'Home') cursor = 0;
    if (event.key === 'End') cursor = bars.length - 1;
    if (event.key === 'ArrowLeft') cursor = Math.max(0, index - 1);
    if (event.key === 'ArrowRight') cursor = Math.min(bars.length - 1, index + 1);
    readout(true);
    draw();
  }

  // 切换范围或标的时同步报价币种并重置旧光标。
  function setBars(values, unit = 'USD') {
    bars = values;
    currency = unit;
    reset();
  }

  canvas.addEventListener('pointermove', point);
  canvas.addEventListener('pointerdown', point);
  canvas.addEventListener('pointerleave', reset);
  canvas.addEventListener('keydown', navigate);
  new ResizeObserver(draw).observe(canvas);
  orca.on('theme', draw);
  return { setBars };
}
