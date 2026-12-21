/** ツリーマップの配置計算（squarified treemap）。面積が value に比例する。 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function treemapLayout<T extends { value: number }>(items: T[], width: number, height: number): (T & Rect)[] {
  const list = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
  const total = list.reduce((s, i) => s + i.value, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const nodes = list.map((item) => ({ item, area: item.value * scale }));
  const out: (T & Rect)[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let row: typeof nodes = [];

  const worst = (r: typeof nodes, side: number): number => {
    let sum = 0;
    let max = 0;
    let min = Infinity;
    for (const n of r) {
      sum += n.area;
      if (n.area > max) max = n.area;
      if (n.area < min) min = n.area;
    }
    const s2 = side * side;
    return Math.max((s2 * max) / (sum * sum), (sum * sum) / (s2 * min));
  };

  const flush = () => {
    const sum = row.reduce((s, n) => s + n.area, 0);
    if (w >= h) {
      const rw = sum / h;
      let yy = y;
      for (const n of row) {
        const rh = n.area / rw;
        out.push({ ...n.item, x, y: yy, w: rw, h: rh });
        yy += rh;
      }
      x += rw;
      w -= rw;
    } else {
      const rh = sum / w;
      let xx = x;
      for (const n of row) {
        const rw = n.area / rh;
        out.push({ ...n.item, x: xx, y, w: rw, h: rh });
        xx += rw;
      }
      y += rh;
      h -= rh;
    }
    row = [];
  };

  let i = 0;
  while (i < nodes.length) {
    const side = Math.min(w, h);
    if (row.length === 0 || worst([...row, nodes[i]], side) <= worst(row, side)) {
      row.push(nodes[i]);
      i++;
    } else {
      flush();
    }
  }
  if (row.length) flush();
  return out;
}
