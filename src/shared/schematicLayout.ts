import type { PinPort, SchematicEdge, SchematicNode } from './types';

export const SCHEMATIC_NODE_WIDTH = 172;
export const SCHEMATIC_NODE_HEADER_H = 26;
export const SCHEMATIC_NODE_FOOTER_H = 20;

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

export function getSchematicNodeHeight(node: SchematicNode): number {
  const subtitleLines = node.subtitle ? node.subtitle.split('\n').length : 0;
  const baseH = 94 + subtitleLines * 14;
  let leftCount = 0;
  let rightCount = 0;
  for (const p of node.pins || []) {
    if (getPinSide(p) === 'left') leftCount++;
    else rightCount++;
  }
  const maxSidePins = Math.max(leftCount, rightCount);
  const pinsH =
    maxSidePins <= 1
      ? 0
      : SCHEMATIC_NODE_HEADER_H + SCHEMATIC_NODE_FOOTER_H + 28 + (maxSidePins - 1) * 24;
  return Math.max(baseH, pinsH);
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
  minGap = 40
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
 * Layered topological layout with generous routing gutters and vertical centering
 * per column so schematics stay balanced and free of overlapping labels/wires.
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

  // 172px block + 116px horizontal wire & port-label gutter
  const COL_X_STEP = 288;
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

  // Second pass: vertically center every column against the tallest column
  const positioned = new Map<string, { x: number; y: number }>();
  for (let c = 0; c <= maxCol; c++) {
    const colNodes = orderedCols[c];
    if (colNodes.length === 0) continue;
    const totalH = colHeights[c];
    let curY = ORIGIN_Y + Math.max(0, (maxColHeight - totalH) / 2);
    const snappedX = Math.round((ORIGIN_X + c * COL_X_STEP) / 16) * 16;

    for (const n of colNodes) {
      const snappedY = Math.round(curY / 16) * 16;
      positioned.set(n.id, { x: snappedX, y: snappedY });
      curY = snappedY + getSchematicNodeHeight(n) + ROW_GAP;
    }
  }

  return nodes.map((n) => {
    const pos = positioned.get(n.id);
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  });
}
