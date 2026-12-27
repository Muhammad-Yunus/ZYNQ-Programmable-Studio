import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '@fluentui/react-components';
import {
  Add16Regular,
  ArrowRedo16Regular,
  ArrowUndo16Regular,
  AutoFitWidth20Regular,
  Cursor16Regular,
  Delete16Regular,
  FullScreenMaximize16Regular,
  Play16Regular,
  Subtract16Regular,
} from '@fluentui/react-icons';
import { BLOCK_LIBRARY, getNodeDomain, type BlockLibraryItem } from '../shared/blockTemplates';
import {
  autoArrangeSchematicNodes,
  getPinSide,
  getSchematicBounds,
  getSchematicNodeHeight as getNodeHeight,
  getSchematicPortPosition as getPortPosition,
  SCHEMATIC_GRID as GRID,
  SCHEMATIC_NODE_FOOTER_H as NODE_FOOTER_H,
  SCHEMATIC_NODE_HEADER_H as NODE_HEADER_H,
  SCHEMATIC_NODE_WIDTH as NODE_WIDTH,
  snapToGrid,
} from '../shared/schematicLayout';
import type {
  BlockImplementationBundle,
  PinPort,
  SchematicEdge,
  SchematicNode,
  SignalType,
} from '../shared/types';

export type CanvasToolMode = 'select' | 'wire' | 'probe';

interface SchematicCanvasProps {
  projectId?: number;
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  blockBundles?: BlockImplementationBundle[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onInspectBlock?: (nodeId: string, focus: 'config' | 'hw' | 'driver') => void;
  onNodesChange: (
    nextNodes: SchematicNode[],
    persist: boolean,
    prevNodesSnapshot?: SchematicNode[]
  ) => void;
  onEdgesChange: (nextEdges: SchematicEdge[]) => void;
  onDropLibraryBlock: (item: BlockLibraryItem, x: number, y: number) => void;
  onRunVivadoTcl: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  undoCount?: number;
  redoCount?: number;
  isRunning?: boolean;
  isBusy?: boolean;
  onProbeSignal?: (label: string) => void;
  onProbeNode?: (node: SchematicNode) => void;
  blockHealthMap?: Record<string, import('../shared/types').DebugBlockHealth>;
  breakpointNodeIds?: string[];
  haltedNodeId?: string | null;
}

const HEADER_TONE_STYLES: Record<
  SchematicNode['headerTone'],
  { headerBg: string; border: string; titleColor: string }
> = {
  blue: {
    headerBg: '#BFDBFE',
    border: '#3B82F6',
    titleColor: '#0F172A',
  },
  green: {
    headerBg: '#BBF7D0',
    border: '#10B981',
    titleColor: '#0F172A',
  },
  yellow: {
    headerBg: '#FEF08A',
    border: '#EAB308',
    titleColor: '#0F172A',
  },
  slate: {
    headerBg: '#E2E8F0',
    border: '#64748B',
    titleColor: '#0F172A',
  },
};

const SIGNAL_COLORS: Record<SignalType, string> = {
  clock: '#2563EB',
  axi_mm: '#2563EB',
  axi_stream: '#10B981',
  control: '#10B981',
  analog_lvds: '#F97316',
  gpio: '#10B981',
  irq: '#EF4444',
};

type Pt = [number, number];

interface ObstacleRect {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface PlacedSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  netKey: string;
}

export interface RenderedEdge {
  edge: SchematicEdge;
  d: string;
  labelX: number;
  labelY: number;
  color: string;
  isBus: boolean;
  netKey: string;
}

export interface WireJunction {
  key: string;
  x: number;
  y: number;
  color: string;
  netKey: string;
  isBus: boolean;
  edgeIds: string[];
  kind?: 'tee' | 'switch' | 'merge';
  tooltip?: string;
}

function isBusSignal(signalType: SignalType): boolean {
  return signalType === 'axi_mm' || signalType === 'axi_stream';
}

function simplifyOrthoPoints(raw: Pt[]): Pt[] {
  const dedup: Pt[] = [];
  for (const p of raw) {
    const q: Pt = [Math.round(p[0]), Math.round(p[1])];
    const last = dedup[dedup.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) {
      dedup.push(q);
    }
  }
  if (dedup.length <= 2) return dedup;
  const out: Pt[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    const colH = a[1] === b[1] && b[1] === c[1];
    const colV = a[0] === b[0] && b[0] === c[0];
    if (!colH && !colV) {
      out.push(b);
    }
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

function pointsToPath(pts: Pt[]): string {
  if (pts.length === 0) return '';
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` L ${pts[i][0]} ${pts[i][1]}`;
  }
  return d;
}

function getBestLabelPoint(pts: Pt[]): Pt {
  if (pts.length === 0) return [0, 0];
  if (pts.length === 1) return pts[0];
  let bestLen = -1;
  let bestPt: Pt = [
    Math.round((pts[0][0] + pts[1][0]) / 2),
    Math.round((pts[0][1] + pts[1][1]) / 2),
  ];
  // Prefer longest horizontal segment so badges sit flat on a wire run
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a[1] === b[1]) {
      const len = Math.abs(b[0] - a[0]);
      if (len > bestLen) {
        bestLen = len;
        bestPt = [Math.round((a[0] + b[0]) / 2), a[1]];
      }
    }
  }
  if (bestLen > 0) return bestPt;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) {
      bestLen = len;
      bestPt = [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)];
    }
  }
  return bestPt;
}

function horizHitsObstacle(
  xa: number,
  xb: number,
  y: number,
  obs: ObstacleRect[],
  pad: number
): ObstacleRect[] {
  const minX = Math.min(xa, xb);
  const maxX = Math.max(xa, xb);
  const hits: ObstacleRect[] = [];
  for (const r of obs) {
    if (y > r.top - pad && y < r.bottom + pad && maxX >= r.left - pad && minX <= r.right + pad) {
      hits.push(r);
    }
  }
  return hits;
}

function vertHitsObstacle(
  x: number,
  ya: number,
  yb: number,
  obs: ObstacleRect[],
  pad: number
): ObstacleRect[] {
  const minY = Math.min(ya, yb);
  const maxY = Math.max(ya, yb);
  const hits: ObstacleRect[] = [];
  for (const r of obs) {
    if (x > r.left - pad && x < r.right + pad && maxY >= r.top - pad && minY <= r.bottom + pad) {
      hits.push(r);
    }
  }
  return hits;
}

function verticalTrackConflicts(
  x: number,
  ya: number,
  yb: number,
  netKey: string,
  placed: PlacedSeg[],
  minGap: number
): boolean {
  const minY = Math.min(ya, yb);
  const maxY = Math.max(ya, yb);
  for (const s of placed) {
    if (s.netKey === netKey) continue;
    if (s.x1 !== s.x2) continue;
    if (Math.abs(s.x1 - x) >= minGap) continue;
    const sMinY = Math.min(s.y1, s.y2);
    const sMaxY = Math.max(s.y1, s.y2);
    if (maxY >= sMinY - 4 && minY <= sMaxY + 4) return true;
  }
  return false;
}

function horizTrackConflicts(
  y: number,
  xa: number,
  xb: number,
  netKey: string,
  placed: PlacedSeg[],
  minGap: number
): boolean {
  const minX = Math.min(xa, xb);
  const maxX = Math.max(xa, xb);
  for (const s of placed) {
    if (s.netKey === netKey) continue;
    if (s.y1 !== s.y2) continue;
    if (Math.abs(s.y1 - y) >= minGap) continue;
    const sMinX = Math.min(s.x1, s.x2);
    const sMaxX = Math.max(s.x1, s.x2);
    if (maxX >= sMinX - 4 && minX <= sMaxX + 4) return true;
  }
  return false;
}

function pickFreeVerticalX(
  preferredX: number,
  minBound: number,
  maxBound: number,
  ya: number,
  yb: number,
  netKey: string,
  obs: ObstacleRect[],
  placed: PlacedSeg[]
): number {
  const step = GRID;
  const maxTries = 24;
  const clampedPref = snapToGrid(preferredX);
  const lo = Math.ceil(Math.min(minBound, maxBound) / GRID) * GRID;
  const hi = Math.floor(Math.max(minBound, maxBound) / GRID) * GRID;
  for (let i = 0; i <= maxTries; i++) {
    const offsets = i === 0 ? [0] : [i * step, -i * step];
    for (const off of offsets) {
      const cand = clampedPref + off;
      if (cand < lo || cand > hi) continue;
      if (vertHitsObstacle(cand, ya, yb, obs, 6).length > 0) continue;
      if (!verticalTrackConflicts(cand, ya, yb, netKey, placed, GRID)) {
        return cand;
      }
    }
  }
  // Relax track spacing first, still strictly clearing obstacles inside bounds
  for (let i = 0; i <= maxTries; i++) {
    const offsets = i === 0 ? [0] : [i * step, -i * step];
    for (const off of offsets) {
      const cand = clampedPref + off;
      if (cand < lo || cand > hi) continue;
      if (vertHitsObstacle(cand, ya, yb, obs, 4).length === 0) {
        return cand;
      }
    }
  }
  // Relax bounds if channel is tight, still avoiding obstacles on the grid
  for (let i = 0; i <= 32; i++) {
    const offsets = i === 0 ? [0] : [i * step, -i * step];
    for (const off of offsets) {
      const cand = clampedPref + off;
      if (vertHitsObstacle(cand, ya, yb, obs, 6).length === 0) {
        return cand;
      }
    }
  }
  return clampedPref;
}

function pickFreeHorizY(
  preferredY: number,
  xa: number,
  xb: number,
  netKey: string,
  obs: ObstacleRect[],
  placed: PlacedSeg[],
  preferDir: -1 | 1 = 1
): number {
  const step = GRID;
  const base = snapToGrid(preferredY);
  for (let i = 0; i <= 32; i++) {
    const cand = base + preferDir * i * step;
    if (horizHitsObstacle(xa, xb, cand, obs, 8).length > 0) continue;
    if (!horizTrackConflicts(cand, xa, xb, netKey, placed, GRID)) {
      return cand;
    }
  }
  for (let i = 1; i <= 32; i++) {
    const cand = base - preferDir * i * step;
    if (horizHitsObstacle(xa, xb, cand, obs, 8).length > 0) continue;
    if (!horizTrackConflicts(cand, xa, xb, netKey, placed, GRID)) {
      return cand;
    }
  }
  // Last resort: obstacle-free corridor even if sharing track spacing
  for (let i = 0; i <= 40; i++) {
    const cand = base + preferDir * i * step;
    if (horizHitsObstacle(xa, xb, cand, obs, 6).length === 0) return cand;
  }
  return base;
}

function recordSegments(pts: Pt[], netKey: string, placed: PlacedSeg[]) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a[0] === b[0] || a[1] === b[1]) {
      placed.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], netKey });
    }
  }
}

function routeAllEdgesOrthogonal(
  nodes: SchematicNode[],
  edges: SchematicEdge[]
): {
  edges: RenderedEdge[];
  junctions: WireJunction[];
} {
  if (nodes.length === 0 || edges.length === 0) {
    return { edges: [], junctions: [] };
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const allObstacles: ObstacleRect[] = nodes.map((n) => ({
    id: n.id,
    left: n.x,
    top: n.y,
    right: n.x + (n.width || NODE_WIDTH),
    bottom: n.y + getNodeHeight(n),
  }));

  interface ResolvedEdge {
    edge: SchematicEdge;
    src: SchematicNode;
    tgt: SchematicNode;
    srcPin: PinPort;
    tgtPin: PinPort;
    srcSide: PinPort['side'];
    tgtSide: PinPort['side'];
    sp: Pt;
    tp: Pt;
    netKey: string;
    tgtKey: string;
    signalType: SignalType;
    isBus: boolean;
    color: string;
  }

  const resolved: ResolvedEdge[] = [];
  for (const edge of edges) {
    const src = nodeMap.get(edge.source);
    const tgt = nodeMap.get(edge.target);
    if (!src || !tgt) continue;
    const srcPin = src.pins.find((p) => p.id === edge.sourceHandle) || src.pins[0];
    const tgtPin = tgt.pins.find((p) => p.id === edge.targetHandle) || tgt.pins[0];
    if (!srcPin || !tgtPin) continue;
    const spObj = getPortPosition(src, srcPin);
    const tpObj = getPortPosition(tgt, tgtPin);
    // Prefer the shared pin protocol when source and target pins agree (prevents stale edge colors)
    const effectiveSig: SignalType =
      srcPin.signalType === tgtPin.signalType ? srcPin.signalType : edge.signalType;
    resolved.push({
      edge,
      src,
      tgt,
      srcPin,
      tgtPin,
      srcSide: getPinSide(srcPin),
      tgtSide: getPinSide(tgtPin),
      sp: [snapToGrid(spObj.x), snapToGrid(spObj.y)],
      tp: [snapToGrid(tpObj.x), snapToGrid(tpObj.y)],
      netKey: `${src.id}:${srcPin.id}`,
      tgtKey: `${tgt.id}:${tgtPin.id}`,
      signalType: effectiveSig,
      isBus: isBusSignal(effectiveSig),
      color: SIGNAL_COLORS[effectiveSig] || '#2563EB',
    });
  }

  // Detect fan-in target ports (2+ wires converging on the same input port)
  const fanInMap = new Map<string, ResolvedEdge[]>();
  for (const item of resolved) {
    const list = fanInMap.get(item.tgtKey);
    if (list) list.push(item);
    else fanInMap.set(item.tgtKey, [item]);
  }
  const fanInMergeXMap = new Map<string, number>();
  for (const [tgtKey, list] of fanInMap.entries()) {
    if (list.length < 2) continue;
    const firstItem = list[0];
    const tgtDomain = getNodeDomain(firstItem.tgt);
    const allPlStream =
      tgtDomain === 'pl' &&
      list.every((r) => getNodeDomain(r.src) === 'pl') &&
      firstItem.tgtPin.signalType === 'axi_stream';
    // Unify wire color across PL AXI-Stream fan-in legs that feed the auto-inserted axis_switch
    if (allPlStream) {
      const swColor = SIGNAL_COLORS.axi_stream;
      for (const r of list) {
        r.signalType = 'axi_stream';
        r.isBus = true;
        r.color = swColor;
      }
    }
    const tgtDir = firstItem.tgtSide === 'left' ? -1 : 1;
    const minSpan = Math.min(...list.map((r) => Math.abs(firstItem.tp[0] - r.sp[0])));
    const offset = minSpan >= GRID * 5 ? GRID * 3 : GRID * 2;
    fanInMergeXMap.set(tgtKey, snapToGrid(firstItem.tp[0] + tgtDir * offset));
  }

  // Group edges by source port so multi-drop nets share one vertical trunk like Vivado
  const groups = new Map<string, ResolvedEdge[]>();
  for (const item of resolved) {
    const list = groups.get(item.netKey);
    if (list) list.push(item);
    else groups.set(item.netKey, [item]);
  }

  // Sort groups left-to-right (bus nets first for clean primary trunks)
  const orderedGroups = Array.from(groups.values()).sort((a, b) => {
    const busDiff = (b[0].isBus ? 1 : 0) - (a[0].isBus ? 1 : 0);
    if (busDiff !== 0) return busDiff;
    const xDiff = a[0].sp[0] - b[0].sp[0];
    if (xDiff !== 0) return xDiff;
    return a[0].sp[1] - b[0].sp[1];
  });

  const placed: PlacedSeg[] = [];
  const renderedEdges: RenderedEdge[] = [];
  const junctions: WireJunction[] = [];

  const STUB = GRID * 2; // 32px (2 grid cells)

  for (const group of orderedGroups) {
    const first = group[0];
    const netKey = first.netKey;
    const sp = first.sp;
    const srcDir = first.srcSide === 'left' ? -1 : 1;
    const srcExitX = sp[0] + srcDir * STUB;

    // Classify forward vs backward edges within this net
    const forward = group.filter((r) => {
      const tgtDir = r.tgtSide === 'left' ? -1 : 1;
      return srcDir === 1 && tgtDir === -1 && r.tp[0] >= sp[0] + STUB * 2;
    });
    const others = group.filter((r) => !forward.includes(r));

    const branchMap = new Map<number, string[]>();
    const trunkYs: number[] = [];
    let sharedTrunkX: number | null = null;

    if (forward.length > 0) {
      // Find nearest target X so the shared trunk fits cleanly before the closest destination
      const minTargetX = Math.min(...forward.map((r) => r.tp[0]));
      const minTargetEntryX = minTargetX - STUB;
      const allYs = [sp[1], ...forward.map((r) => r.tp[1])];
      const spanMinY = Math.min(...allYs);
      const spanMaxY = Math.max(...allYs);

      // Filter obstacles that aren't the source node itself
      const trunkObs = allObstacles.filter((r) => r.id !== first.src.id);

      // Align single-drop forward legs entering a fan-in port onto the shared mergeX column
      const fanInMergeX =
        forward.length === 1 ? fanInMergeXMap.get(forward[0].tgtKey) : undefined;
      const canUseFanInX =
        fanInMergeX !== undefined &&
        fanInMergeX >= srcExitX &&
        vertHitsObstacle(fanInMergeX, spanMinY, spanMaxY, trunkObs, 6).length === 0;

      // Keep multi-drop trunks near the source stub so they clear long left-side target labels
      const preferredX =
        canUseFanInX
          ? fanInMergeX
          : forward.length > 1
          ? snapToGrid(Math.min(srcExitX, minTargetEntryX))
          : snapToGrid((srcExitX + minTargetEntryX) / 2);

      const minBound = Math.min(srcExitX, minTargetEntryX);
      const maxBound = Math.max(srcExitX, minTargetEntryX);
      sharedTrunkX = canUseFanInX
        ? fanInMergeX
        : pickFreeVerticalX(
            preferredX,
            minBound,
            maxBound,
            spanMinY,
            spanMaxY,
            netKey,
            trunkObs,
            placed
          );

      // Register source stub attachment on trunk
      if (spanMaxY - spanMinY > 2) {
        trunkYs.push(sp[1]);
        branchMap.set(sp[1], []);
      }

      // Sort targets vertically for clean trunk traversal
      const sortedFwd = [...forward].sort((a, b) => a.tp[1] - b.tp[1]);
      for (const item of sortedFwd) {
        const tp = item.tp;
        const otherObs = allObstacles.filter(
          (r) => r.id !== item.src.id && r.id !== item.tgt.id
        );

        let pts: Pt[];
        const exitHits = horizHitsObstacle(sp[0], sharedTrunkX, sp[1], otherObs, 6);
        const directHits = horizHitsObstacle(sharedTrunkX, tp[0], tp[1], otherObs, 6);
        const verticalHits = vertHitsObstacle(sharedTrunkX, sp[1], tp[1], otherObs, 6);

        if (exitHits.length === 0 && directHits.length === 0 && verticalHits.length === 0) {
          pts = [sp, [sharedTrunkX, sp[1]], [sharedTrunkX, tp[1]], tp];
        } else {
          // Route around blocking nodes via a clear horizontal corridor above or below
          const allHits = [...exitHits, ...directHits, ...verticalHits];
          const blockLeft = Math.min(...allHits.map((h) => h.left));
          const blockRight = Math.max(...allHits.map((h) => h.right));
          const blockTop = Math.min(...allHits.map((h) => h.top));
          const blockBottom = Math.max(...allHits.map((h) => h.bottom));
          const avgY = (sp[1] + tp[1]) / 2;
          const goAbove = Math.abs(avgY - blockTop) <= Math.abs(blockBottom - avgY);
          const prefCorridorY = goAbove
            ? snapToGrid(blockTop - GRID * 2)
            : snapToGrid(blockBottom + GRID * 2);

          // Ensure detour leaves source on the clear LEFT side of any blocking node
          const detourExitX =
            exitHits.length > 0 || vertHitsObstacle(sharedTrunkX, sp[1], prefCorridorY, otherObs, 6).length > 0
              ? pickFreeVerticalX(
                  Math.min(sp[0] + STUB, snapToGrid(blockLeft - GRID * 2)),
                  sp[0] + GRID,
                  Math.max(sp[0] + GRID, snapToGrid(blockLeft - GRID)),
                  Math.min(sp[1], prefCorridorY),
                  Math.max(sp[1], prefCorridorY),
                  netKey,
                  allObstacles.filter((r) => r.id !== item.src.id),
                  placed
                )
              : sharedTrunkX;

          // Ensure detour enters target on the clear RIGHT side of any blocking node
          const entryMinBound =
            directHits.length > 0
              ? Math.min(tp[0] - GRID, Math.max(detourExitX + GRID, snapToGrid(blockRight + GRID)))
              : detourExitX + GRID;
          const entryX = pickFreeVerticalX(
            Math.max(entryMinBound, tp[0] - STUB),
            entryMinBound,
            tp[0] - GRID,
            Math.min(prefCorridorY, tp[1]),
            Math.max(prefCorridorY, tp[1]),
            netKey,
            allObstacles.filter((r) => r.id !== item.tgt.id),
            placed
          );

          const corridorY = pickFreeHorizY(
            prefCorridorY,
            detourExitX,
            entryX,
            netKey,
            allObstacles,
            placed,
            goAbove ? -1 : 1
          );
          pts = [
            sp,
            [detourExitX, sp[1]],
            [detourExitX, corridorY],
            [entryX, corridorY],
            [entryX, tp[1]],
            tp,
          ];
        }

        const clean = simplifyOrthoPoints(pts);
        recordSegments(clean, netKey, placed);

        // Track trunk attachment Y for multi-drop junction dot calculation
        if (clean.length >= 2) {
          const trunkSeg = clean.find((p, i) => {
            const next = clean[i + 1];
            return next && p[0] === sharedTrunkX && next[0] === sharedTrunkX;
          });
          if (trunkSeg) {
            const idx = clean.indexOf(trunkSeg);
            const yA = clean[idx][1];
            const yB = clean[idx + 1][1];
            // The Y farthest from sp[1] along the trunk is where this edge branches out
            const branchY = Math.abs(yA - sp[1]) >= Math.abs(yB - sp[1]) ? yA : yB;
            trunkYs.push(branchY);
            const list = branchMap.get(branchY) ?? [];
            list.push(item.edge.id);
            branchMap.set(branchY, list);
            // Also track edge id on sp[1] so selecting any edge highlights the source tee
            const srcList = branchMap.get(sp[1]) ?? [];
            srcList.push(item.edge.id);
            branchMap.set(sp[1], srcList);
          } else {
            // Collinear horizontal edge straight across trunk
            trunkYs.push(sp[1]);
            const srcList = branchMap.get(sp[1]) ?? [];
            srcList.push(item.edge.id);
            branchMap.set(sp[1], srcList);
          }
        }

        const [lx, ly] = getBestLabelPoint(clean);
        renderedEdges.push({
          edge: item.edge,
          d: pointsToPath(clean),
          labelX: lx,
          labelY: ly,
          color: item.color,
          isBus: item.isBus,
          netKey,
        });
      }

      // Emit Vivado-style junction dots at multi-drop branch points on the shared trunk
      if (sharedTrunkX !== null && forward.length >= 2 && trunkYs.length >= 2) {
        const minY = Math.min(...trunkYs);
        const maxY = Math.max(...trunkYs);
        const uniqueYs = Array.from(new Set(trunkYs)).sort((a, b) => a - b);
        for (const y of uniqueYs) {
          const edgeIds = branchMap.get(y) ?? [];
          const isInterior = y > minY && y < maxY;
          const isMultiBranchAtEnd = edgeIds.length >= 2 && (y === sp[1] ? false : true);
          // Also dot source tee if a branch goes straight horizontally AND trunk goes up/down
          const isSrcStraightTee = y === sp[1] && forward.some((f) => f.tp[1] === sp[1]);
          if (isInterior || isSrcStraightTee || isMultiBranchAtEnd) {
            junctions.push({
              key: `${netKey}@${sharedTrunkX},${y}`,
              x: sharedTrunkX,
              y,
              color: first.color,
              netKey,
              isBus: first.isBus,
              edgeIds: edgeIds.length > 0 ? edgeIds : forward.map((f) => f.edge.id),
            });
          }
        }
      }
    }

    // Route backward, same-side, or stacked edges cleanly outside block bodies
    for (const item of others) {
      const tp = item.tp;
      const tgtDir = item.tgtSide === 'left' ? -1 : 1;
      const srcTop = item.src.y;
      const srcBottom = item.src.y + getNodeHeight(item.src);
      const tgtTop = item.tgt.y;
      const tgtBottom = item.tgt.y + getNodeHeight(item.tgt);

      // Determine horizontal corridor between source & target or outside both
      const midGapTop = Math.min(srcBottom, tgtBottom);
      const midGapBottom = Math.max(srcTop, tgtTop);
      const hasVerticalGap = midGapBottom - midGapTop >= 28;
      const preferAbove = !hasVerticalGap && sp[1] <= (srcTop + srcBottom) / 2;

      const prefExitX =
        sharedTrunkX !== null && srcDir === 1 ? sharedTrunkX : sp[0] + srcDir * STUB;
      const exitX = pickFreeVerticalX(
        prefExitX,
        prefExitX - GRID * 3,
        prefExitX + GRID * 3,
        Math.min(sp[1], tp[1]),
        Math.max(sp[1], tp[1]),
        netKey,
        allObstacles.filter((r) => r.id !== item.src.id),
        placed
      );
      const prefEntryX = tp[0] + tgtDir * STUB;
      const entryX = pickFreeVerticalX(
        prefEntryX,
        prefEntryX - GRID * 3,
        prefEntryX + GRID * 3,
        Math.min(sp[1], tp[1]),
        Math.max(sp[1], tp[1]),
        netKey,
        allObstacles.filter((r) => r.id !== item.tgt.id),
        placed
      );

      let prefCorridorY: number;
      let dir: -1 | 1 = 1;
      if (hasVerticalGap) {
        prefCorridorY = snapToGrid((midGapTop + midGapBottom) / 2);
        dir = 1;
      } else if (preferAbove) {
        prefCorridorY = snapToGrid(Math.min(srcTop, tgtTop) - GRID * 2);
        dir = -1;
      } else {
        prefCorridorY = snapToGrid(Math.max(srcBottom, tgtBottom) + GRID * 2);
        dir = 1;
      }

      const corridorY = pickFreeHorizY(
        prefCorridorY,
        exitX,
        entryX,
        netKey,
        allObstacles,
        placed,
        dir
      );

      const clean = simplifyOrthoPoints([
        sp,
        [exitX, sp[1]],
        [exitX, corridorY],
        [entryX, corridorY],
        [entryX, tp[1]],
        tp,
      ]);
      recordSegments(clean, netKey, placed);

      const [lx, ly] = getBestLabelPoint(clean);
      renderedEdges.push({
        edge: item.edge,
        d: pointsToPath(clean),
        labelX: lx,
        labelY: ly,
        color: item.color,
        isBus: item.isBus,
        netKey,
      });
    }
  }

  // Emit fan-in junction markers (SW badge for PL AXI-Stream axis_switch, dot for software merge)
  for (const [tgtKey, list] of fanInMap.entries()) {
    if (list.length < 2) continue;
    const mergeX = fanInMergeXMap.get(tgtKey);
    if (mergeX === undefined) continue;
    const firstItem = list[0];
    const tgtDomain = getNodeDomain(firstItem.tgt);
    const allPlStream =
      tgtDomain === 'pl' &&
      list.every((r) => getNodeDomain(r.src) === 'pl') &&
      firstItem.tgtPin.signalType === 'axi_stream';
    junctions.push({
      key: `fanin:${tgtKey}@${mergeX},${firstItem.tp[1]}`,
      x: mergeX,
      y: firstItem.tp[1],
      color: allPlStream ? SIGNAL_COLORS.axi_stream : firstItem.color,
      netKey: tgtKey,
      isBus: allPlStream || firstItem.isBus,
      edgeIds: list.map((r) => r.edge.id),
      kind: allPlStream ? 'switch' : 'merge',
      tooltip: allPlStream
        ? `Auto axis_switch (${list.length}:1) inserted during Vivado build for ${firstItem.tgt.label}.${firstItem.tgtPin.label} — arbitrates ${list.map((r) => r.src.label).join(' + ')} without multi-driver conflict`
        : `${list.length} sources merged into ${firstItem.tgt.label}.${firstItem.tgtPin.label}: ${list.map((r) => r.src.label).join(', ')}`,
    });
  }

  return { edges: renderedEdges, junctions };
}

function NodeSchematicArt({ type, category }: { type: string; category: SchematicNode['category'] }) {
  switch (type) {
    case 'clock_gen':
    case 'clock_wiz':
    case 'ps_fclk':
    case 'proc_reset':
      return (
        <svg viewBox="0 0 64 26" className="w-12 h-6 text-blue-600" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M4 20h10V6h12v14h12V6h12v14h10" />
        </svg>
      );
    case 'adc_capture':
    case 'adc_dual_ddr':
    case 'dac_tx_lvds':
    case 'xadc_wiz':
      return (
        <svg viewBox="0 0 64 30" className="w-12 h-7" fill="none">
          <path d="M8 15h12" stroke="#10B981" strokeWidth="1.6" />
          <path d="M22 6l12 9-12 9V6z" stroke="#10B981" strokeWidth="1.6" fill="#ECFDF5" />
          <path d="M35 6v18M42 15h14M44 10v10" stroke="#10B981" strokeWidth="1.6" />
        </svg>
      );
    case 'fir_filter':
    case 'cic_decimator':
    case 'iir_biquad':
      return (
        <svg viewBox="0 0 64 32" className="w-12 h-7" fill="none">
          <path
            d="M4 24c8 0 12-18 20-18s12 18 20 18c6 0 10-8 16-8"
            stroke="#EA580C"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="44" cy="18" r="5" fill="#FEF08A" stroke="#EAB308" strokeWidth="1.2" />
          <path d="M42 18h4M44 16v4" stroke="#B45309" strokeWidth="1.2" />
        </svg>
      );
    case 'fft_dsp':
    case 'fft_pl_ip':
    case 'ila_probe':
      return (
        <svg viewBox="0 0 64 30" className="w-12 h-7 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M6 25h52M8 25V4" />
          <path d="M12 25l3-8 3 8 4-16 4 16 4-11 4 11 4-6 4 6 4-13 4 13" strokeLinecap="round" />
        </svg>
      );
    case 'dma_controller':
    case 'axi_vdma':
      return (
        <svg viewBox="0 0 64 32" className="w-12 h-7 text-blue-600" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="32" cy="16" r="10" fill="#EFF6FF" />
          <path d="M16 16h10M38 16h10M32 6v6M32 20v6" />
          <circle cx="32" cy="16" r="3" fill="#3B82F6" />
        </svg>
      );
    case 'memory_cma':
    case 'ps_sd_fatfs':
      return (
        <svg viewBox="0 0 64 32" className="w-12 h-7 text-blue-600" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="32" cy="16" r="11" fill="#DBEAFE" />
          <circle cx="32" cy="16" r="5" fill="#FFFFFF" />
          <path d="M32 5v6M32 21v6M21 16h6M37 16h6M24 8l4 4M36 20l4 4" strokeWidth="1.1" />
        </svg>
      );
    case 'fifo_buffer':
      return (
        <svg viewBox="0 0 64 24" className="w-12 h-5 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M8 7h38l-5-4M8 13h44l-5 4M8 19h32" strokeLinecap="round" />
        </svg>
      );
    case 'telemetry_sink':
    case 'ps_lwip':
    case 'emio_gmii':
    case 'udp_offload':
      return (
        <svg viewBox="0 0 64 30" className="w-12 h-7 text-blue-600" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="18" cy="15" r="3" fill="#EFF6FF" />
          <circle cx="44" cy="7" r="3" fill="#EFF6FF" />
          <circle cx="44" cy="23" r="3" fill="#EFF6FF" />
          <path d="M21 14l20-6M21 16l20 6M44 10v10" />
        </svg>
      );
    case 'gpio_pin':
    case 'ps_gpio_blink':
      return (
        <svg viewBox="0 0 64 30" className="w-12 h-7" fill="none">
          <line x1="8" y1="10" x2="20" y2="10" stroke="#64748B" strokeWidth="1.5" />
          <line x1="8" y1="20" x2="20" y2="20" stroke="#64748B" strokeWidth="1.5" />
          <circle cx="28" cy="10" r="6" fill="#BBF7D0" stroke="#16A34A" strokeWidth="1.5" />
          <circle cx="28" cy="10" r="2.2" fill="#16A34A" />
          <circle cx="28" cy="20" r="6" fill="#FECACA" stroke="#DC2626" strokeWidth="1.5" />
          <circle cx="28" cy="20" r="2.2" fill="#DC2626" />
          <path d="M38 10h16M38 20h16" stroke="#64748B" strokeWidth="1.5" strokeDasharray="3 2" />
        </svg>
      );
    default:
      if (category === 'sdr') {
        return (
          <svg viewBox="0 0 64 28" className="w-11 h-6 text-amber-600" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M12 22V10M6 14c0-4 12-4 12 0M22 14h34M26 14c3-7 6-7 9 0s6 7 9 0 6-7 9 0" strokeLinecap="round" />
          </svg>
        );
      }
      if (category === 'audio') {
        return (
          <svg viewBox="0 0 64 28" className="w-11 h-6 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M8 14h6M18 9v10M24 5v18M30 8v12M36 4v20M42 9v10M48 11v6M54 14h4" strokeLinecap="round" />
          </svg>
        );
      }
      if (category === 'video') {
        return (
          <svg viewBox="0 0 64 28" className="w-11 h-6 text-blue-600" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="12" y="5" width="40" height="18" rx="2" fill="#EFF6FF" />
            <path d="M26 10l12 4-12 4v-8z" fill="#3B82F6" />
          </svg>
        );
      }
      return (
        <svg viewBox="0 0 64 28" className="w-11 h-6 text-slate-600" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="20" y="5" width="24" height="18" rx="2" fill="#F8FAFC" />
          <path d="M12 10h8M12 18h8M44 10h8M44 18h8" />
        </svg>
      );
  }
}

export default function SchematicCanvas({
  projectId,
  nodes,
  edges,
  blockBundles = [],
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onInspectBlock,
  onNodesChange,
  onEdgesChange,
  onDropLibraryBlock,
  onRunVivadoTcl,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  undoCount = 0,
  redoCount = 0,
  isRunning = false,
  isBusy = false,
  onProbeSignal,
  onProbeNode,
  blockHealthMap,
  breakpointNodeIds = [],
  haltedNodeId = null,
}: SchematicCanvasProps) {
  const bundleByNodeId = useMemo(
    () => new Map(blockBundles.map((b) => [b.nodeId, b])),
    [blockBundles]
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [toolMode, setToolMode] = useState<CanvasToolMode>('select');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 32, y: 36 });
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  zoomRef.current = zoom;
  panRef.current = pan;
  const userAdjustedViewRef = useRef(false);

  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const dragOffsetRef = useRef({ dx: 0, dy: 0 });
  const liveNodesRef = useRef<SchematicNode[]>(nodes);
  liveNodesRef.current = nodes;

  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef({ mx: 0, my: 0, px: 0, py: 0 });

  const fitToCanvas = useCallback((targetNodes: SchematicNode[] = liveNodesRef.current) => {
    const el = containerRef.current;
    if (!el || targetNodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 120) return;

    const bounds = getSchematicBounds(targetNodes);
    // Reserve dynamic horizontal room for left/right port labels near the outer edges
    let maxLeftLabelChars = 0;
    let maxRightLabelChars = 0;
    for (const n of targetNodes) {
      const nw = n.width || NODE_WIDTH;
      if (n.x - bounds.minX < 180) {
        for (const p of n.pins) {
          if (getPinSide(p) === 'left') {
            maxLeftLabelChars = Math.max(maxLeftLabelChars, p.label.length);
          }
        }
      }
      if (bounds.maxX - (n.x + nw) < 180) {
        for (const p of n.pins) {
          if (getPinSide(p) === 'right' && p.label !== 'm_axis' && p.label !== 'm_axi') {
            maxRightLabelChars = Math.max(maxRightLabelChars, p.label.length);
          }
        }
      }
    }
    const labelPadLeft = Math.min(110, Math.max(40, maxLeftLabelChars * 6.5 + 16));
    const labelPadRight = Math.min(88, Math.max(36, maxRightLabelChars * 6.5 + 16));
    const contentW = bounds.width + labelPadLeft + labelPadRight;
    const contentH = bounds.height + 24;

    const padTop = 64;
    const padBottom = 112;
    const padSide = 36;
    const availW = Math.max(200, rect.width - padSide * 2);
    const availH = Math.max(180, rect.height - padTop - padBottom);

    const rawScale = Math.min(availW / contentW, availH / contentH);
    const nextZoom = Math.min(1.05, Math.max(0.28, Number(rawScale.toFixed(3))));

    const worldCenterX = bounds.minX - labelPadLeft + contentW / 2;
    const worldCenterY = bounds.minY - 12 + contentH / 2;

    const viewCenterX = rect.width / 2;
    const viewCenterY = padTop + availH / 2;

    const nextPan = {
      x: Math.round(viewCenterX - worldCenterX * nextZoom),
      y: Math.round(viewCenterY - worldCenterY * nextZoom),
    };

    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }, []);

  // Auto-fit when opening a project or switching between projects
  useEffect(() => {
    userAdjustedViewRef.current = false;
    const raf = requestAnimationFrame(() => fitToCanvas(liveNodesRef.current));
    return () => cancelAnimationFrame(raf);
  }, [projectId, fitToCanvas]);

  // Keep canvas cleanly centered on resize / splitter drag until user manually pans or zooms
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (userAdjustedViewRef.current) return;
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => fitToCanvas(liveNodesRef.current));
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [fitToCanvas]);

  const [pendingWire, setPendingWire] = useState<{
    nodeId: string;
    pinId: string;
    direction: PinPort['direction'];
    side: 'left' | 'right';
    signalType: SignalType;
    x: number;
    y: number;
  } | null>(null);
  const [mouseWorld, setMouseWorld] = useState<{ x: number; y: number } | null>(null);

  const clientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan, zoom]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;

      // Normalize wheel delta across mouse wheel & trackpad / deltaMode
      const rawDelta =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
      const clampedDelta = Math.max(-180, Math.min(180, rawDelta));
      const factor = Math.exp(-clampedDelta * 0.0018);

      const prevZoom = zoomRef.current;
      const prevPan = panRef.current;
      const nextZoom = Math.min(2.2, Math.max(0.35, Number((prevZoom * factor).toFixed(3))));
      if (nextZoom === prevZoom) return;

      const worldX = (cursorX - prevPan.x) / prevZoom;
      const worldY = (cursorY - prevPan.y) / prevZoom;
      const nextPan = {
        x: cursorX - worldX * nextZoom,
        y: cursorY - worldY * nextZoom,
      };

      userAdjustedViewRef.current = true;
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (selectedEdgeId) {
      onEdgesChange(edges.filter((ed) => ed.id !== selectedEdgeId));
      onSelectEdge(null);
      return;
    }
    if (selectedNodeId) {
      const nextNodes = nodes.filter((n) => n.id !== selectedNodeId);
      onNodesChange(nextNodes, true);
      onSelectNode(null);
    }
  }, [edges, nodes, onEdgesChange, onNodesChange, onSelectEdge, onSelectNode, selectedEdgeId, selectedNodeId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        active?.isContentEditable
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (pendingWire) {
          setPendingWire(null);
          setMouseWorld(null);
        } else {
          onSelectNode(null);
          onSelectEdge(null);
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && (selectedNodeId || selectedEdgeId)) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDeleteSelected, onSelectEdge, onSelectNode, pendingWire, selectedEdgeId, selectedNodeId]);

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === containerRef.current || (e.target as HTMLElement).dataset.canvasBg === 'true') {
      onSelectNode(null);
      onSelectEdge(null);
      setPendingWire(null);
      if (toolMode === 'select') {
        setIsPanning(true);
        panStartRef.current = {
          mx: e.clientX,
          my: e.clientY,
          px: pan.x,
          py: pan.y,
        };
      }
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (pendingWire) {
      setMouseWorld(clientToWorld(e.clientX, e.clientY));
    }

    if (draggingNodeId) {
      const world = clientToWorld(e.clientX, e.clientY);
      const snappedX = Math.max(0, Math.round((world.x - dragOffsetRef.current.dx) / 16) * 16);
      const snappedY = Math.max(0, Math.round((world.y - dragOffsetRef.current.dy) / 16) * 16);
      const updated = liveNodesRef.current.map((n) =>
        n.id === draggingNodeId ? { ...n, x: snappedX, y: snappedY } : n
      );
      onNodesChange(updated, false);
      return;
    }

    if (isPanning) {
      userAdjustedViewRef.current = true;
      setPan({
        x: panStartRef.current.px + (e.clientX - panStartRef.current.mx),
        y: panStartRef.current.py + (e.clientY - panStartRef.current.my),
      });
    }
  };

  const dragStartNodesRef = useRef<SchematicNode[] | null>(null);

  const commitDragEnd = useCallback(() => {
    if (draggingNodeId) {
      const startSnap = dragStartNodesRef.current;
      dragStartNodesRef.current = null;
      setDraggingNodeId(null);
      const curNodes = liveNodesRef.current;
      const moved =
        !startSnap ||
        startSnap.length !== curNodes.length ||
        curNodes.some((n, idx) => n.x !== startSnap[idx]?.x || n.y !== startSnap[idx]?.y);
      if (moved) {
        onNodesChange(curNodes, true, startSnap ?? undefined);
      }
    }
    if (isPanning) {
      setIsPanning(false);
    }
  }, [draggingNodeId, isPanning, onNodesChange]);

  useEffect(() => {
    if (!draggingNodeId && !isPanning) return;
    const onWinMouseUp = () => commitDragEnd();
    window.addEventListener('mouseup', onWinMouseUp);
    return () => window.removeEventListener('mouseup', onWinMouseUp);
  }, [commitDragEnd, draggingNodeId, isPanning]);

  const handleCanvasMouseUp = () => {
    commitDragEnd();
  };

  const handleNodeMouseDown = (e: React.MouseEvent, node: SchematicNode) => {
    e.stopPropagation();
    onSelectNode(node.id);
    onSelectEdge(null);

    if (toolMode === 'probe') {
      onProbeSignal?.(`${node.label} (${node.config?.baseAddress || node.config?.pinAssignment || 'Active'})`);
      onProbeNode?.(node);
      return;
    }

    if (toolMode === 'select') {
      const world = clientToWorld(e.clientX, e.clientY);
      dragOffsetRef.current = {
        dx: world.x - node.x,
        dy: world.y - node.y,
      };
      dragStartNodesRef.current = liveNodesRef.current.map((n) => ({ ...n }));
      setDraggingNodeId(node.id);
    }
  };

  const handlePortClick = (e: React.MouseEvent, node: SchematicNode, pin: PinPort) => {
    e.stopPropagation();
    const portPos = getPortPosition(node, pin);

    if (toolMode === 'probe') {
      onProbeSignal?.(`${node.label}.${pin.label} [${pin.signalType.toUpperCase()}]`);
      return;
    }

    if (!pendingWire) {
      setPendingWire({
        nodeId: node.id,
        pinId: pin.id,
        direction: pin.direction,
        side: getPinSide(pin),
        signalType: pin.signalType,
        x: portPos.x,
        y: portPos.y,
      });
      setMouseWorld(portPos);
      if (toolMode !== 'wire') setToolMode('wire');
      return;
    }

    if (pendingWire.nodeId === node.id && pendingWire.pinId === pin.id) {
      setPendingWire(null);
      setMouseWorld(null);
      return;
    }

    // Orient edge from output (right) -> input (left) even if the user started on an input pin
    const flip = pendingWire.side === 'left' && getPinSide(pin) === 'right';
    const srcNodeId = flip ? node.id : pendingWire.nodeId;
    const srcPinId = flip ? pin.id : pendingWire.pinId;
    const tgtNodeId = flip ? pendingWire.nodeId : node.id;
    const tgtPinId = flip ? pendingWire.pinId : pin.id;

    const alreadyExists = edges.some(
      (ed) =>
        ed.source === srcNodeId &&
        ed.sourceHandle === srcPinId &&
        ed.target === tgtNodeId &&
        ed.targetHandle === tgtPinId
    );
    if (alreadyExists) {
      setPendingWire(null);
      setMouseWorld(null);
      return;
    }

    const sigType =
      pendingWire.signalType === 'irq' || pin.signalType === 'irq'
        ? 'irq'
        : flip
        ? pin.signalType
        : pendingWire.signalType;

    const newEdge: SchematicEdge = {
      id: `edge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      source: srcNodeId,
      sourceHandle: srcPinId,
      target: tgtNodeId,
      targetHandle: tgtPinId,
      signalType: sigType,
      label: sigType === 'irq' ? 'IRQ_F2P[0]' : undefined,
    };

    onEdgesChange([...edges, newEdge]);
    setPendingWire(null);
    setMouseWorld(null);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const blockType = e.dataTransfer.getData('application/zynqflow-block');
    if (!blockType) return;
    const item = BLOCK_LIBRARY.find((b) => b.type === blockType);
    if (!item) return;
    const world = clientToWorld(e.clientX, e.clientY);
    onDropLibraryBlock(
      item,
      Math.max(0, snapToGrid(world.x - NODE_WIDTH / 2)),
      Math.max(0, snapToGrid(world.y - 48))
    );
  };

  const handleAutoLayout = () => {
    const arranged = autoArrangeSchematicNodes(nodes, edges);
    liveNodesRef.current = arranged;
    onNodesChange(arranged, true);
    userAdjustedViewRef.current = false;
    requestAnimationFrame(() => fitToCanvas(arranged));
  };

  const { edges: renderedEdges, junctions } = useMemo(
    () => routeAllEdgesOrthogonal(nodes, edges),
    [nodes, edges]
  );
  const minimapViewBox = useMemo(() => {
    const b = getSchematicBounds(nodes);
    const pad = 48;
    return `${Math.floor(b.minX - pad)} ${Math.floor(b.minY - pad)} ${Math.ceil(
      b.width + pad * 2
    )} ${Math.ceil(b.height + pad * 2)}`;
  }, [nodes]);

  return (
    <div
      ref={containerRef}
      data-canvas-bg="true"
      onMouseDown={handleCanvasMouseDown}
      onMouseMove={handleCanvasMouseMove}
      onMouseUp={handleCanvasMouseUp}
      onMouseLeave={handleCanvasMouseUp}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={handleDrop}
      className="relative flex-1 h-full overflow-hidden select-none"
      style={{
        backgroundColor: '#F8F9FB',
        backgroundImage: 'radial-gradient(circle, #CBD5E1 1.15px, transparent 1.15px)',
        backgroundSize: `${GRID * zoom}px ${GRID * zoom}px`,
        backgroundPosition: `${pan.x - (GRID / 2) * zoom}px ${pan.y - (GRID / 2) * zoom}px`,
        cursor: isPanning ? 'grabbing' : toolMode === 'wire' ? 'crosshair' : 'default',
      }}
    >
      {/* Top Floating Toolbar */}
      <div className="absolute top-3 left-3 z-20 flex items-center gap-1 bg-white border border-slate-200 rounded-md px-1.5 py-1 shadow-xs">
        <button
          type="button"
          onClick={() => {
            setToolMode('select');
            setPendingWire(null);
          }}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
            toolMode === 'select'
              ? 'bg-slate-900 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Cursor16Regular />
          <span>Select</span>
        </button>

        <button
          type="button"
          onClick={() => setToolMode('wire')}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
            toolMode === 'wire'
              ? 'bg-[#CFB904] text-[#1F1B06] font-semibold'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <span className="font-mono text-[11px]">—•—</span>
          <span>Wire</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setToolMode('probe');
            setPendingWire(null);
          }}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors whitespace-nowrap ${
            toolMode === 'probe'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <span className="w-2.5 h-2.5 rounded-full border border-current inline-block" />
          <span>Probe</span>
        </button>

        <div className="w-px h-4 bg-slate-200 mx-0.5" />

        {onUndo && onRedo && (
          <>
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title={
                canUndo
                  ? `Undo (Ctrl+Z) · ${undoCount} step${undoCount === 1 ? '' : 's'} available`
                  : 'Nothing to undo (Ctrl+Z)'
              }
              aria-label="Undo"
              className={`inline-flex items-center justify-center p-1.5 rounded transition-colors ${
                canUndo
                  ? 'text-slate-700 hover:bg-slate-100'
                  : 'text-slate-300 cursor-not-allowed'
              }`}
            >
              <ArrowUndo16Regular />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title={
                canRedo
                  ? `Redo (Ctrl+Y) · ${redoCount} step${redoCount === 1 ? '' : 's'} available`
                  : 'Nothing to redo (Ctrl+Y)'
              }
              aria-label="Redo"
              className={`inline-flex items-center justify-center p-1.5 rounded transition-colors ${
                canRedo
                  ? 'text-slate-700 hover:bg-slate-100'
                  : 'text-slate-300 cursor-not-allowed'
              }`}
            >
              <ArrowRedo16Regular />
            </button>
            <div className="w-px h-4 bg-slate-200 mx-0.5" />
          </>
        )}

        <button
          type="button"
          onClick={handleAutoLayout}
          title="Auto-arrange blocks into clean columns with non-overlapping wire channels"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap"
        >
          <AutoFitWidth20Regular className="w-4 h-4" />
          <span>Auto-Layout</span>
        </button>

        <button
          type="button"
          onClick={onRunVivadoTcl}
          disabled={isRunning || isBusy}
          title={
            isRunning
              ? 'Vivado Block Design synthesis is running in the background'
              : isBusy
              ? 'Another build or JTAG operation is currently running'
              : 'Run Vivado Block Design Synthesis & Bitstream'
          }
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-semibold transition-colors whitespace-nowrap ${
            isRunning
              ? 'bg-[#FAF5D4] text-[#494107] border border-[#E5D35E] cursor-wait'
              : isBusy
              ? 'text-slate-400 cursor-not-allowed'
              : 'text-[#494107] hover:bg-[#FAF5D4]'
          }`}
        >
          {isRunning ? <Spinner size="extra-tiny" /> : <Play16Regular />}
          <span>{isRunning ? 'Synthesizing...' : 'Vivado Bitstream'}</span>
        </button>

        {(selectedNodeId || selectedEdgeId) && (
          <button
            type="button"
            onClick={handleDeleteSelected}
            title="Delete selected block or net"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] font-medium text-red-600 hover:bg-red-50 transition-colors"
          >
            <Delete16Regular />
          </button>
        )}
      </div>

      {/* Pending wire banner */}
      {pendingWire && (
        <div className="absolute top-3 right-3 z-20 bg-[#EAD971] border border-[#CFB904] text-[#1F1B06] text-[11px] font-semibold px-2.5 py-1 rounded shadow-xs">
          Click a target pin to connect net (Esc / click background to cancel)
        </div>
      )}

      {/* World Transform Layer */}
      <div
        data-canvas-bg="true"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
          position: 'absolute',
          inset: 0,
        }}
      >
        {/* SVG Vivado IP Integrator-Style Orthogonal Interconnect Layer */}
        <svg
          className="overflow-visible pointer-events-none"
          style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}
        >
          {renderedEdges.map(({ edge, d, labelX, labelY, color, isBus }) => {
            const isSel = selectedEdgeId === edge.id;
            const strokeWidth = isBus ? (isSel ? 4.2 : 3.2) : isSel ? 2.6 : 1.7;
            const haloWidth = isBus ? (isSel ? 6.6 : 5.4) : isSel ? 4.8 : 3.8;
            return (
              <g key={edge.id} className="pointer-events-auto cursor-pointer">
                {/* Invisible wider hit target */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEdge(edge.id);
                    onSelectNode(null);
                    if (toolMode === 'probe') {
                      onProbeSignal?.(`Net ${edge.sourceHandle} -> ${edge.targetHandle} [${edge.signalType}]`);
                    }
                  }}
                />
                {/* Crisp canvas halo under wires so crossings stay distinct */}
                <path
                  d={d}
                  fill="none"
                  stroke="#F8F9FB"
                  strokeWidth={haloWidth}
                  strokeLinejoin="miter"
                  strokeLinecap="square"
                />
                <path
                  d={d}
                  fill="none"
                  stroke={isSel ? '#0F172A' : color}
                  strokeWidth={strokeWidth}
                  strokeLinejoin="miter"
                  strokeLinecap="square"
                />
                {edge.label === 'IRQ_F2P[0]' && (
                  <g transform={`translate(${Math.round(labelX) - 36}, ${Math.round(labelY) + 6})`}>
                    <rect
                      x={0}
                      y={0}
                      width={72}
                      height={14}
                      rx={2}
                      fill="#FFFFFF"
                      stroke="#FCA5A5"
                      strokeWidth={1}
                    />
                    <text
                      x={4}
                      y={10}
                      fontSize="9"
                      fontWeight="600"
                      fill="#DC2626"
                      fontFamily="var(--font-mono)"
                    >
                      IRQ_F2P[0]
                    </text>
                    <rect x={60} y={3} width={8} height={8} rx={1} fill="#EF4444" />
                  </g>
                )}
              </g>
            );
          })}

          {/* Multi-drop fan-out dots & fan-in axis_switch (SW) / merge markers */}
          {junctions.map((j) => {
            const isSel = selectedEdgeId ? j.edgeIds.includes(selectedEdgeId) : false;
            if (j.kind === 'switch') {
              return (
                <g
                  key={j.key}
                  transform={`translate(${j.x - 11}, ${j.y - 7})`}
                  className="pointer-events-auto cursor-help"
                >
                  <title>{j.tooltip}</title>
                  <rect
                    x={0}
                    y={0}
                    width={22}
                    height={14}
                    rx={3}
                    fill={isSel ? '#0F172A' : '#ECFDF5'}
                    stroke={isSel ? '#0F172A' : '#059669'}
                    strokeWidth={1.25}
                  />
                  <text
                    x={11}
                    y={10}
                    textAnchor="middle"
                    fontSize="8.5"
                    fontWeight="700"
                    fill={isSel ? '#FFFFFF' : '#065F46'}
                    fontFamily="var(--font-mono)"
                  >
                    SW
                  </text>
                </g>
              );
            }
            return (
              <circle
                key={j.key}
                cx={j.x}
                cy={j.y}
                r={j.isBus ? 3.5 : 2.8}
                fill={isSel ? '#0F172A' : j.color}
                stroke="#F8F9FB"
                strokeWidth={0.8}
                className={j.tooltip ? 'pointer-events-auto cursor-help' : undefined}
              >
                {j.tooltip && <title>{j.tooltip}</title>}
              </circle>
            );
          })}

          {pendingWire && mouseWorld && (() => {
            const sx = snapToGrid(pendingWire.x);
            const sy = snapToGrid(pendingWire.y);
            const tx = snapToGrid(mouseWorld.x);
            const ty = snapToGrid(mouseWorld.y);
            const dir = pendingWire.side === 'left' ? -1 : 1;
            const forward = (dir === 1 && tx >= sx + GRID * 2) || (dir === -1 && tx <= sx - GRID * 2);
            const midX = forward ? snapToGrid((sx + tx) / 2) : sx + dir * GRID * 2;
            const previewD = `M ${sx} ${sy} L ${midX} ${sy} L ${midX} ${ty} L ${tx} ${ty}`;
            const isBus = isBusSignal(pendingWire.signalType);
            return (
              <path
                d={previewD}
                fill="none"
                stroke={SIGNAL_COLORS[pendingWire.signalType] || '#2563EB'}
                strokeWidth={isBus ? 2.8 : 1.7}
                strokeLinejoin="miter"
                strokeLinecap="square"
                strokeDasharray="5 4"
              />
            );
          })()}
        </svg>

        {/* Schematic Nodes Layer */}
        {nodes.map((node) => {
          const tone = HEADER_TONE_STYLES[node.headerTone] || HEADER_TONE_STYLES.blue;
          const domain = getNodeDomain(node);
          const bundle = bundleByNodeId.get(node.id);
          const isSelected = selectedNodeId === node.id;
          const borderW = isSelected ? 2 : 1.25;
          const h = getNodeHeight(node);
          const w = node.width || NODE_WIDTH;

          const health = blockHealthMap?.[node.id];
          const hasBp = breakpointNodeIds.includes(node.id);
          const isHaltedHere = haltedNodeId === node.id;

          return (
            <div
              key={node.id}
              onMouseDown={(e) => handleNodeMouseDown(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onSelectNode(node.id);
                onInspectBlock?.(node.id, 'config');
              }}
              style={{
                position: 'absolute',
                left: node.x,
                top: node.y,
                width: w,
                height: h,
                borderColor: isHaltedHere ? '#DC2626' : isSelected ? '#0F172A' : tone.border,
                borderWidth: isHaltedHere ? 2.5 : borderW,
              }}
              className={`bg-white rounded-md transition-shadow hover:shadow-[0_4px_10px_rgba(15,23,42,0.1)] flex flex-col ${
                isHaltedHere
                  ? 'shadow-[0_0_0_3px_rgba(220,38,38,0.25)]'
                  : 'shadow-[0_2px_6px_rgba(15,23,42,0.06)]'
              }`}
            >
              {/* Pastel Header with Domain Marker (PL vs PS) + Optional Live Debug Status */}
              <div
                style={{
                  backgroundColor: tone.headerBg,
                  borderBottomColor: tone.border,
                  height: NODE_HEADER_H - borderW,
                }}
                className="shrink-0 px-2 flex items-center justify-between gap-1 rounded-t-[4px] border-b"
              >
                <div className="flex items-center gap-1 min-w-0">
                  {hasBp && (
                    <span
                      title="Active Hardware Breakpoint"
                      className="w-2.5 h-2.5 rounded-full bg-red-600 border border-white shadow-xs shrink-0"
                    />
                  )}
                  <span className="text-[11.5px] font-semibold text-slate-900 truncate">
                    {node.label}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {health && health.state !== 'unknown' && (
                    <span
                      title={health.detail || health.badge}
                      className={`px-1 py-[1px] rounded-xs text-[8.5px] font-mono font-bold leading-none border ${
                        health.state === 'ok'
                          ? 'bg-emerald-600 text-white border-emerald-700'
                          : health.state === 'fault'
                          ? 'bg-red-600 text-white border-red-700'
                          : 'bg-amber-500 text-white border-amber-600'
                      }`}
                    >
                      {health.badge || health.state.toUpperCase()}
                    </span>
                  )}
                  <span
                    title={
                      domain === 'pl'
                        ? 'PL Block: Hardware Verilog/IP + Vitis C Driver'
                        : 'PS Software Task (ARM Cortex-A9 FreeRTOS)'
                    }
                    className={`shrink-0 px-1 py-[1px] rounded-xs text-[9px] font-mono font-bold leading-none border ${
                      domain === 'pl'
                        ? 'bg-amber-50/90 text-amber-900 border-amber-400/80'
                        : 'bg-slate-900 text-white border-slate-900'
                    }`}
                  >
                    {domain.toUpperCase()}
                  </span>
                </div>
              </div>

              {/* Body */}
              <div className="flex-1 min-h-0 px-2 py-1 flex flex-col items-center justify-between text-center overflow-hidden">
                <div className="text-[11px] font-medium text-slate-700 truncate max-w-full">
                  {node.instanceName}
                </div>

                <NodeSchematicArt type={node.type} category={node.category} />

                {node.subtitle && (
                  <div className="text-[10px] leading-tight text-slate-600 whitespace-pre-line font-mono line-clamp-2">
                    {node.subtitle}
                  </div>
                )}
              </div>

              {/* Unified Packaging Footer inside each block (PL = Verilog + Vitis C; PS = FreeRTOS C) */}
              <div
                style={{ height: NODE_FOOTER_H }}
                className="shrink-0 px-1.5 border-t border-slate-200/80 bg-slate-50/90 rounded-b-[4px] flex items-center justify-between gap-1"
              >
                {domain === 'pl' ? (
                  <>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNode(node.id);
                        onInspectBlock?.(node.id, 'hw');
                      }}
                      title={bundle?.hwSummary || 'Inspect Verilog RTL / Vivado IP'}
                      className="px-1 py-[1px] rounded-xs bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300/80 text-[9px] font-mono font-semibold leading-none truncate"
                    >
                      {bundle?.hwKind === 'verilog_rtl' ? 'Verilog .v' : 'BD IP'}
                    </button>
                    <span className="text-[9px] text-slate-400 font-bold">+</span>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNode(node.id);
                        onInspectBlock?.(node.id, 'driver');
                      }}
                      title={bundle?.driverSummary || 'Inspect PS Vitis C Driver'}
                      className="px-1 py-[1px] rounded-xs bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 text-[9px] font-mono font-semibold leading-none truncate"
                    >
                      Vitis .c/.h
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNode(node.id);
                        onInspectBlock?.(node.id, 'driver');
                      }}
                      title={bundle?.driverSummary || 'Inspect PS FreeRTOS Task C Source'}
                      className="px-1 py-[1px] rounded-xs bg-slate-200/80 hover:bg-slate-300/80 text-slate-900 border border-slate-300 text-[9px] font-mono font-semibold leading-none truncate"
                    >
                      FreeRTOS .c
                    </button>
                    <span className="text-[9px] font-mono text-slate-500">0 LUTs</span>
                  </>
                )}
              </div>

              {/* Ports (strictly left = input, right = output) */}
              {node.pins.map((pin) => {
                const side = getPinSide(pin);
                const pos = getPortPosition(node, pin);
                const relX = pos.x - node.x;
                const relY = pos.y - node.y;
                const color = SIGNAL_COLORS[pin.signalType] || '#2563EB';
                const isPendingSource =
                  pendingWire?.nodeId === node.id && pendingWire?.pinId === pin.id;

                return (
                  <div
                    key={pin.id}
                    onClick={(e) => handlePortClick(e, node, pin)}
                    title={`${pin.label} (${side === 'left' ? 'input / left' : 'output / right'}, ${pin.signalType})`}
                    style={{
                      position: 'absolute',
                      left: relX - 5 - borderW,
                      top: relY - 5 - borderW,
                      width: 10,
                      height: 10,
                      borderColor: color,
                      backgroundColor: isPendingSource ? color : '#FFFFFF',
                    }}
                    className="rounded-xs border-[1.75px] cursor-crosshair hover:scale-125 transition-transform z-10"
                  >
                    {/* Port label positioned slightly above centerline so wires never clip */}
                    {side === 'left' && (
                      <span
                        className={`absolute right-3 -top-3.5 px-0.5 rounded-xs bg-[#F8F9FB]/90 text-[9.5px] font-mono whitespace-nowrap pointer-events-none max-w-[116px] truncate leading-none ${
                          pin.signalType === 'analog_lvds'
                            ? 'text-slate-800 font-semibold'
                            : 'text-slate-600'
                        }`}
                      >
                        {pin.label}
                      </span>
                    )}
                    {side === 'right' && pin.label !== 'm_axis' && pin.label !== 'm_axi' && (
                      <span className="absolute left-3 -top-3.5 px-0.5 rounded-xs bg-[#F8F9FB]/90 text-[9.5px] font-mono text-slate-600 whitespace-nowrap pointer-events-none max-w-[96px] truncate leading-none">
                        {pin.label}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* Bottom-Left Minimap + Zoom Controls */}
      <div className="absolute bottom-3 left-3 z-20 flex flex-col gap-1.5">
        <div className="w-[152px] h-[88px] bg-white/95 border border-slate-200 rounded-md p-1.5 shadow-xs pointer-events-none">
          <svg
            viewBox={minimapViewBox}
            preserveAspectRatio="xMidYMid meet"
            className="w-full h-full bg-[#F8F9FB] rounded-xs"
          >
            {renderedEdges.map(({ edge, d, color, isBus }) => (
              <path
                key={edge.id}
                d={d}
                fill="none"
                stroke={color}
                strokeWidth={isBus ? 7 : 4.5}
                strokeLinejoin="miter"
                opacity={0.8}
              />
            ))}
            {nodes.map((n) => (
              <rect
                key={n.id}
                x={n.x}
                y={n.y}
                width={n.width || NODE_WIDTH}
                height={getNodeHeight(n)}
                rx={10}
                fill={HEADER_TONE_STYLES[n.headerTone]?.headerBg || '#BFDBFE'}
                stroke={HEADER_TONE_STYLES[n.headerTone]?.border || '#3B82F6'}
                strokeWidth={5}
              />
            ))}
          </svg>
        </div>

        <div className="inline-flex items-center bg-white border border-slate-200 rounded-md shadow-xs overflow-hidden w-fit">
          <button
            type="button"
            title="Zoom Out (or scroll down)"
            onClick={() => {
              userAdjustedViewRef.current = true;
              setZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))));
            }}
            className="px-2 py-1 text-slate-700 hover:bg-slate-100 border-r border-slate-200"
          >
            <Subtract16Regular />
          </button>
          <button
            type="button"
            title="Fit schematic to canvas"
            onClick={() => {
              userAdjustedViewRef.current = false;
              fitToCanvas(liveNodesRef.current);
            }}
            className="px-2.5 py-1 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-100 tabular-nums"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            title="Zoom In (or scroll up)"
            onClick={() => {
              userAdjustedViewRef.current = true;
              setZoom((z) => Math.min(2.2, Number((z + 0.1).toFixed(2))));
            }}
            className="px-2 py-1 text-slate-700 hover:bg-slate-100 border-l border-slate-200"
          >
            <Add16Regular />
          </button>
          <button
            type="button"
            title="Fit all blocks to canvas"
            onClick={() => {
              userAdjustedViewRef.current = false;
              fitToCanvas(liveNodesRef.current);
            }}
            className="px-2 py-1 text-slate-700 hover:bg-slate-100 border-l border-slate-200 inline-flex items-center gap-1 text-[11px] font-medium"
          >
            <FullScreenMaximize16Regular />
            <span>Fit</span>
          </button>
        </div>
      </div>
    </div>
  );
}
