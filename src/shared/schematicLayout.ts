import type { PinPort, SchematicEdge, SchematicNode } from './types';

export const SCHEMATIC_GRID = 16;
export const SCHEMATIC_NODE_WIDTH = 176; // 11 * 16
export const SCHEMATIC_NODE_HEADER_H = 32; // 2 * 16
export const SCHEMATIC_NODE_FOOTER_H = 24;
export const SCHEMATIC_PORT_STEP_Y = 32; // 2 * 16

export function snapToGrid(value: number): number {
  return Math.round(value / SCHEMATIC_GRID) * SCHEMATIC_GRID;
}

/**
 * Enforce schematic flow convention: inputs always sit on the left,
 * outputs always sit on the right (never top or bottom).
 */
export function getPinSide(pin: Pick<PinPort, 'direction' | 'side'>): 'left' | 'right' {
  if (pin.direction === 'in') return 'left';
  if (pin.direction === 'out') return 'right';
  return pin.side === 'left' ? 'left' : 'right';
}

export function normalizeNodePinSides(pins: PinPort[]): PinPort[] {
  return pins.map((p) => {
    const side = getPinSide(p);
    return p.side === side ? p : { ...p, side };
  });
}

/**
 * Always returns an exact multiple of 32px (128, 160, 192, ...) so every
 * block's vertical midpoint sits cleanly on a 16px grid line when centered.
 */
export function getSchematicNodeHeight(node: SchematicNode): number {
  const subtitleLines = node.subtitle ? node.subtitle.split('\n').length : 0;
  const baseH = subtitleLines >= 2 ? 160 : 128;
  let leftCount = 0;
  let rightCount = 0;
  for (const p of node.pins || []) {
    if (getPinSide(p) === 'left') leftCount++;
    else rightCount++;
  }
  const maxSidePins = Math.max(leftCount, rightCount);
  const pinsH = maxSidePins <= 1 ? 128 : 64 + maxSidePins * SCHEMATIC_PORT_STEP_Y;
  const raw = Math.max(baseH, pinsH);
  return Math.ceil(raw / 32) * 32;
}

/**
 * Symmetrical grid-locked port position: because node heights are multiples
 * of 32px and port pitch is 32px, every port lands on an exact 16px dot
 * relative to node.x / node.y (and single-pin nodes align horizontally at h/2).
 */
export function getSchematicPortPosition(
  node: SchematicNode,
  pin: PinPort
): { x: number; y: number } {
  const w = node.width || SCHEMATIC_NODE_WIDTH;
  const h = getSchematicNodeHeight(node);
  const side = getPinSide(pin);
  const sameSide = (node.pins || []).filter((p) => getPinSide(p) === side);
  const idx = Math.max(
    0,
    sameSide.findIndex((p) => p.id === pin.id)
  );
  const count = sameSide.length || 1;
  const centerY = h / 2;
  const relY = centerY + (idx - (count - 1) / 2) * SCHEMATIC_PORT_STEP_Y;

  return {
    x: side === 'left' ? node.x : node.x + w,
    y: node.y + relY,
  };
}

export interface SchematicBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export function getSchematicBounds(nodes: SchematicNode[]): SchematicBounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 480, width: 800, height: 480 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const w = n.width || SCHEMATIC_NODE_WIDTH;
    const h = getSchematicNodeHeight(n);
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + w > maxX) maxX = n.x + w;
    if (n.y + h > maxY) maxY = n.y + h;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function hasCrampedOrOverlappingNodes(
  nodes: SchematicNode[],
  minGap = 48
): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const ax2 = a.x + (a.width || SCHEMATIC_NODE_WIDTH);
    const ay2 = a.y + getSchematicNodeHeight(a);
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const bx2 = b.x + (b.width || SCHEMATIC_NODE_WIDTH);
      const by2 = b.y + getSchematicNodeHeight(b);
      const gapX = Math.max(a.x - bx2, b.x - ax2);
      const gapY = Math.max(a.y - by2, b.y - ay2);
      if (gapX < 0 && gapY < 0) return true;
      if (gapX < minGap && gapY < minGap) return true;
    }
  }
  return false;
}

/**
 * Layered topological layout with symmetric 16px grid-aligned routing gutters
 * and vertical centering per column so schematics stay balanced and crisp.
 */
export function autoArrangeSchematicNodes(
  nodes: SchematicNode[],
  edges: SchematicEdge[]
): SchematicNode[] {
  if (nodes.length === 0) return nodes;
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const n of nodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    if (e.source === e.target) continue;
    outgoing.get(e.source)?.push(e.target);
    incoming.get(e.target)?.push(e.source);
  }

  // Longest-path layering with cycle protection
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const computeLayer = (id: string): number => {
    if (layer.has(id)) return layer.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const preds = incoming.get(id) || [];
    let lvl = 0;
    for (const p of preds) {
      lvl = Math.max(lvl, computeLayer(p) + 1);
    }
    visiting.delete(id);
    layer.set(id, lvl);
    return lvl;
  };
  for (const n of nodes) computeLayer(n.id);

  // Group nodes into columns
  const colMap = new Map<number, SchematicNode[]>();
  for (const n of nodes) {
    const c = layer.get(n.id) ?? 0;
    const list = colMap.get(c) || [];
    list.push(n);
    colMap.set(c, list);
  }

  const maxCol = Math.max(0, ...colMap.keys());
  const yCenter = new Map<string, number>();
  for (const n of nodes) {
    yCenter.set(n.id, n.y + getSchematicNodeHeight(n) / 2);
  }

  // 176px block + 128px (8 grid cells) horizontal wire & port-label gutter
  const COL_X_STEP = 304;
  const ROW_GAP = 64;
  const ORIGIN_X = 64;
  const ORIGIN_Y = 48;

  // First pass: sort each column by barycenter and compute total column height
  const orderedCols: SchematicNode[][] = [];
  const colHeights: number[] = [];
  let maxColHeight = 0;

  for (let c = 0; c <= maxCol; c++) {
    const colNodes = [...(colMap.get(c) || [])];
    colNodes.sort((a, b) => {
      const aPreds = (incoming.get(a.id) || []).map((id) => yCenter.get(id) ?? a.y);
      const bPreds = (incoming.get(b.id) || []).map((id) => yCenter.get(id) ?? b.y);
      const aScore = aPreds.length ? aPreds.reduce((s, v) => s + v, 0) / aPreds.length : a.y;
      const bScore = bPreds.length ? bPreds.reduce((s, v) => s + v, 0) / bPreds.length : b.y;
      return aScore - bScore;
    });

    let totalH = 0;
    colNodes.forEach((n, idx) => {
      totalH += getSchematicNodeHeight(n);
      if (idx > 0) totalH += ROW_GAP;
    });

    orderedCols.push(colNodes);
    colHeights.push(totalH);
    if (totalH > maxColHeight) maxColHeight = totalH;

    // Update tentative yCenter for downstream barycenter sorting
    let curY = ORIGIN_Y;
    for (const n of colNodes) {
      const h = getSchematicNodeHeight(n);
      yCenter.set(n.id, curY + h / 2);
      curY += h + ROW_GAP;
    }
  }

  // Second pass: vertically center every column against the tallest column on the grid
  const positioned = new Map<string, { x: number; y: number }>();
  for (let c = 0; c <= maxCol; c++) {
    const colNodes = orderedCols[c];
    if (colNodes.length === 0) continue;
    const totalH = colHeights[c];
    let curY = ORIGIN_Y + Math.max(0, (maxColHeight - totalH) / 2);
    const snappedX = snapToGrid(ORIGIN_X + c * COL_X_STEP);

    for (const n of colNodes) {
      const snappedY = snapToGrid(curY);
      positioned.set(n.id, { x: snappedX, y: snappedY });
      curY = snappedY + getSchematicNodeHeight(n) + ROW_GAP;
    }
  }

  // Third pass: align directly connected ports horizontally (zero Z-jogs on straight bus runs)
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const getPortRelY = (node: SchematicNode, handleId: string): number | null => {
    const pin = (node.pins || []).find((p) => p.id === handleId);
    if (!pin) return null;
    return getSchematicPortPosition({ ...node, y: 0 }, pin).y;
  };
  const edgeWeight = (sig: SchematicEdge['signalType']): number => {
    if (sig === 'axi_mm' || sig === 'axi_stream') return 3;
    if (sig === 'control' || sig === 'analog_lvds' || sig === 'gpio') return 2;
    return 1; // clock / irq detour cleanly when needed
  };

  const canShiftInCol = (col: SchematicNode[], idx: number, nextY: number): boolean => {
    const h = getSchematicNodeHeight(col[idx]);
    if (idx > 0) {
      const prev = col[idx - 1];
      const prevPos = positioned.get(prev.id)!;
      if (nextY < prevPos.y + getSchematicNodeHeight(prev) + ROW_GAP) return false;
    }
    if (idx < col.length - 1) {
      const next = col[idx + 1];
      const nextPos = positioned.get(next.id)!;
      if (nextY + h + ROW_GAP > nextPos.y) return false;
    }
    return true;
  };

  const relaxColumn = (c: number, dir: 'left' | 'right' | 'both') => {
    const col = orderedCols[c];
    for (let idx = 0; idx < col.length; idx++) {
      const n = col[idx];
      const curPos = positioned.get(n.id)!;
      const deltas: Array<{ dy: number; w: number }> = [];

      for (const e of edges) {
        if (e.source === e.target) continue;
        const src = nodeById.get(e.source);
        const tgt = nodeById.get(e.target);
        if (!src || !tgt) continue;
        const sLayer = layer.get(src.id) ?? 0;
        const tLayer = layer.get(tgt.id) ?? 0;
        if (Math.abs(tLayer - sLayer) !== 1) continue;

        if (e.target === n.id && (dir === 'left' || dir === 'both')) {
          const sRel = getPortRelY(src, e.sourceHandle);
          const tRel = getPortRelY(tgt, e.targetHandle);
          if (sRel !== null && tRel !== null) {
            const desiredY = positioned.get(src.id)!.y + sRel - tRel;
            deltas.push({ dy: desiredY - curPos.y, w: edgeWeight(e.signalType) });
          }
        } else if (e.source === n.id && (dir === 'right' || dir === 'both')) {
          const sRel = getPortRelY(src, e.sourceHandle);
          const tRel = getPortRelY(tgt, e.targetHandle);
          if (sRel !== null && tRel !== null) {
            const desiredY = positioned.get(tgt.id)!.y + tRel - sRel;
            deltas.push({ dy: desiredY - curPos.y, w: edgeWeight(e.signalType) });
          }
        }
      }

      if (deltas.length === 0) continue;
      // Pick the highest-priority small shift (<= 48px) that straightens the dominant connection
      const bestWeight = Math.max(...deltas.map((d) => d.w));
      const topDeltas = deltas.filter((d) => d.w === bestWeight);
      // Prefer an exact zero-jog match if all top-priority links agree, else closest small shift
      const zeroOrSmall = topDeltas
        .map((d) => snapToGrid(d.dy))
        .filter((dy) => Math.abs(dy) <= 48);
      if (zeroOrSmall.length === 0) continue;

      const avg = zeroOrSmall.reduce((s, v) => s + v, 0) / zeroOrSmall.length;
      const targetDy = snapToGrid(avg);
      if (targetDy === 0) continue;
      const candidateY = curPos.y + targetDy;
      if (canShiftInCol(col, idx, candidateY)) {
        positioned.set(n.id, { x: curPos.x, y: candidateY });
      }
    }
  };

  for (let pass = 0; pass < 3; pass++) {
    for (let c = 1; c <= maxCol; c++) relaxColumn(c, 'left');
    for (let c = maxCol - 1; c >= 0; c--) relaxColumn(c, 'right');
  }

  // Keep top margin aligned cleanly at ORIGIN_Y (48px) on the 16px grid
  let minY = Infinity;
  for (const pos of positioned.values()) {
    if (pos.y < minY) minY = pos.y;
  }
  const shiftY = Number.isFinite(minY) && minY < ORIGIN_Y ? snapToGrid(ORIGIN_Y - minY) : 0;
  if (shiftY !== 0) {
    for (const [id, pos] of positioned.entries()) {
      positioned.set(id, { x: pos.x, y: pos.y + shiftY });
    }
  }

  return nodes.map((n) => {
    const pos = positioned.get(n.id);
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  });
}
