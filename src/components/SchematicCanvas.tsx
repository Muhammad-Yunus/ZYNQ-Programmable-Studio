import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Add16Regular,
  AutoFitWidth20Regular,
  Cursor16Regular,
  Delete16Regular,
  Play16Regular,
  Subtract16Regular,
} from '@fluentui/react-icons';
import { BLOCK_LIBRARY, getNodeDomain, type BlockLibraryItem } from '../shared/blockTemplates';
import type {
  BlockImplementationBundle,
  PinPort,
  SchematicEdge,
  SchematicNode,
  SignalType,
} from '../shared/types';

export type CanvasToolMode = 'select' | 'wire' | 'probe';

interface SchematicCanvasProps {
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  blockBundles?: BlockImplementationBundle[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string | null) => void;
  onInspectBlock?: (nodeId: string, focus: 'hw' | 'driver') => void;
  onNodesChange: (nextNodes: SchematicNode[], persist: boolean) => void;
  onEdgesChange: (nextEdges: SchematicEdge[]) => void;
  onDropLibraryBlock: (item: BlockLibraryItem, x: number, y: number) => void;
  onRunVivadoTcl: () => void;
  onProbeSignal?: (label: string) => void;
}

const NODE_WIDTH = 172;
const NODE_HEADER_H = 26;
const NODE_FOOTER_H = 20;

function getNodeHeight(node: SchematicNode): number {
  const subtitleLines = node.subtitle ? node.subtitle.split('\n').length : 0;
  return 94 + subtitleLines * 14;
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

function getPortPosition(node: SchematicNode, pin: PinPort): { x: number; y: number } {
  const w = node.width || NODE_WIDTH;
  const h = getNodeHeight(node);
  const sameSide = node.pins.filter((p) => p.side === pin.side);
  const idx = Math.max(
    0,
    sameSide.findIndex((p) => p.id === pin.id)
  );
  const count = sameSide.length || 1;

  if (pin.side === 'left') {
    const startY = NODE_HEADER_H + 14;
    const avail = Math.max(22, h - NODE_HEADER_H - NODE_FOOTER_H - 22);
    const step = count > 1 ? avail / (count - 1) : 0;
    return { x: node.x, y: node.y + (count === 1 ? NODE_HEADER_H + avail / 2 + 4 : startY + idx * step) };
  }
  if (pin.side === 'right') {
    const startY = NODE_HEADER_H + 14;
    const avail = Math.max(22, h - NODE_HEADER_H - NODE_FOOTER_H - 22);
    const step = count > 1 ? avail / (count - 1) : 0;
    return { x: node.x + w, y: node.y + (count === 1 ? NODE_HEADER_H + avail / 2 + 4 : startY + idx * step) };
  }
  if (pin.side === 'top') {
    const step = w / (count + 1);
    return { x: node.x + step * (idx + 1), y: node.y };
  }
  const step = w / (count + 1);
  return { x: node.x + step * (idx + 1), y: node.y + h };
}

type Pt = [number, number];

function getSideNormal(side: PinPort['side']): Pt {
  switch (side) {
    case 'right':
      return [1, 0];
    case 'left':
      return [-1, 0];
    case 'bottom':
      return [0, 1];
    case 'top':
      return [0, -1];
  }
}

function evalCubic(p0: Pt, c1: Pt, c2: Pt, p3: Pt, t: number): Pt {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return [
    a * p0[0] + b * c1[0] + c * c2[0] + d * p3[0],
    a * p0[1] + b * c1[1] + c * c2[1] + d * p3[1],
  ];
}

function computeBezierControlPoints(
  sp: Pt,
  tp: Pt,
  srcSide: PinPort['side'],
  tgtSide: PinPort['side'],
  laneBias: number
): { c1: Pt; c2: Pt } {
  const sn = getSideNormal(srcSide);
  const tn = getSideNormal(tgtSide);
  const dx = tp[0] - sp[0];
  const dy = tp[1] - sp[1];
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  const srcHoriz = srcSide === 'left' || srcSide === 'right';
  const tgtHoriz = tgtSide === 'left' || tgtSide === 'right';

  if (srcHoriz && tgtHoriz) {
    const isForward =
      (srcSide === 'right' && tgtSide === 'left' && dx >= 0) ||
      (srcSide === 'left' && tgtSide === 'right' && dx <= 0);

    if (isForward) {
      // Smooth classic S-curve between facing ports
      const off = Math.max(28, Math.min(160, absDx * 0.52));
      return {
        c1: [Math.round(sp[0] + sn[0] * off), Math.round(sp[1] + laneBias)],
        c2: [Math.round(tp[0] + tn[0] * off), Math.round(tp[1] - laneBias)],
      };
    }

    if (srcSide !== tgtSide) {
      // Backward facing ports (e.g., upper block right -> lower block left):
      // Strictly monotonic Y with smooth horizontal exit/entry handles — never twists or loops
      const off = Math.max(58, Math.min(108, 44 + absDx * 0.22 + absDy * 0.1));
      const archY = absDy < 28 ? (sp[1] < 220 ? -54 : 54) : 0;
      return {
        c1: [Math.round(sp[0] + sn[0] * off), Math.round(sp[1] + archY + laneBias)],
        c2: [Math.round(tp[0] + tn[0] * off), Math.round(tp[1] + archY - laneBias)],
      };
    }

    // Same-side ports (e.g., right -> right or left -> left)
    const off = Math.max(48, Math.min(110, 32 + absDy * 0.3));
    return {
      c1: [Math.round(sp[0] + sn[0] * off), Math.round(sp[1] + laneBias)],
      c2: [Math.round(tp[0] + tn[0] * off), Math.round(tp[1] - laneBias)],
    };
  }

  if (!srcHoriz && !tgtHoriz) {
    // Vertical ports (top/bottom)
    const off = Math.max(36, Math.min(140, absDy * 0.5 + 16));
    return {
      c1: [Math.round(sp[0] + laneBias), Math.round(sp[1] + sn[1] * off)],
      c2: [Math.round(tp[0] - laneBias), Math.round(tp[1] + tn[1] * off)],
    };
  }

  // Orthogonal pin pairing (e.g., right -> top, bottom -> left)
  const dist = Math.hypot(dx, dy);
  const off = Math.max(40, Math.min(120, dist * 0.45));
  return {
    c1: [
      Math.round(sp[0] + sn[0] * off + (sn[0] === 0 ? laneBias : 0)),
      Math.round(sp[1] + sn[1] * off + (sn[1] === 0 ? laneBias : 0)),
    ],
    c2: [
      Math.round(tp[0] + tn[0] * off - (tn[0] === 0 ? laneBias : 0)),
      Math.round(tp[1] + tn[1] * off - (tn[1] === 0 ? laneBias : 0)),
    ],
  };
}

function routeAllEdgesBezier(
  nodes: SchematicNode[],
  edges: SchematicEdge[]
): Array<{
  edge: SchematicEdge;
  d: string;
  labelX: number;
  labelY: number;
  color: string;
}> {
  if (nodes.length === 0 || edges.length === 0) return [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  // Fan multi-drop wires slightly apart so parallel connections on the same pin stay distinct
  const portTotals = new Map<string, number>();
  for (const edge of edges) {
    portTotals.set(
      `${edge.source}:${edge.sourceHandle}`,
      (portTotals.get(`${edge.source}:${edge.sourceHandle}`) ?? 0) + 1
    );
  }
  const portSeen = new Map<string, number>();

  const result: Array<{
    edge: SchematicEdge;
    d: string;
    labelX: number;
    labelY: number;
    color: string;
  }> = [];

  for (const edge of edges) {
    const src = nodeMap.get(edge.source);
    const tgt = nodeMap.get(edge.target);
    if (!src || !tgt) continue;

    const srcPin = src.pins.find((p) => p.id === edge.sourceHandle) || src.pins[0];
    const tgtPin = tgt.pins.find((p) => p.id === edge.targetHandle) || tgt.pins[0];
    if (!srcPin || !tgtPin) continue;

    const spObj = getPortPosition(src, srcPin);
    const tpObj = getPortPosition(tgt, tgtPin);
    const sp: Pt = [Math.round(spObj.x), Math.round(spObj.y)];
    const tp: Pt = [Math.round(tpObj.x), Math.round(tpObj.y)];

    const srcKey = `${src.id}:${srcPin.id}`;
    const srcIdx = portSeen.get(srcKey) ?? 0;
    portSeen.set(srcKey, srcIdx + 1);
    const srcTotal = portTotals.get(srcKey) ?? 1;
    const laneBias = (srcIdx - (srcTotal - 1) / 2) * 10;

    const { c1, c2 } = computeBezierControlPoints(sp, tp, srcPin.side, tgtPin.side, laneBias);
    const mid = evalCubic(sp, c1, c2, tp, 0.5);

    result.push({
      edge,
      d: `M ${sp[0]} ${sp[1]} C ${c1[0]} ${c1[1]}, ${c2[0]} ${c2[1]}, ${tp[0]} ${tp[1]}`,
      labelX: mid[0],
      labelY: mid[1],
      color: SIGNAL_COLORS[edge.signalType] || '#2563EB',
    });
  }

  return result;
}

function autoArrangeSchematicNodes(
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

  // Group into columns and preserve vertical order / predecessor barycenter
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
    yCenter.set(n.id, n.y);
  }

  const COL_X_STEP = 272; // 166px block + 106px routing gutter
  const ROW_GAP = 48;
  const positioned = new Map<string, { x: number; y: number }>();

  for (let c = 0; c <= maxCol; c++) {
    const colNodes = colMap.get(c) || [];
    colNodes.sort((a, b) => {
      const aPreds = (incoming.get(a.id) || []).map((id) => yCenter.get(id) ?? a.y);
      const bPreds = (incoming.get(b.id) || []).map((id) => yCenter.get(id) ?? b.y);
      const aScore = aPreds.length ? aPreds.reduce((s, v) => s + v, 0) / aPreds.length : a.y;
      const bScore = bPreds.length ? bPreds.reduce((s, v) => s + v, 0) / bPreds.length : b.y;
      return aScore - bScore;
    });

    let curY = 48;
    for (const n of colNodes) {
      const snappedX = Math.round((48 + c * COL_X_STEP) / 16) * 16;
      const snappedY = Math.round(curY / 16) * 16;
      positioned.set(n.id, { x: snappedX, y: snappedY });
      yCenter.set(n.id, snappedY);
      curY = snappedY + getNodeHeight(n) + ROW_GAP;
    }
  }

  return nodes.map((n) => {
    const pos = positioned.get(n.id);
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  });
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
  onProbeSignal,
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

  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const dragOffsetRef = useRef({ dx: 0, dy: 0 });
  const liveNodesRef = useRef<SchematicNode[]>(nodes);
  liveNodesRef.current = nodes;

  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef({ mx: 0, my: 0, px: 0, py: 0 });

  const [pendingWire, setPendingWire] = useState<{
    nodeId: string;
    pinId: string;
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
      setPan({
        x: panStartRef.current.px + (e.clientX - panStartRef.current.mx),
        y: panStartRef.current.py + (e.clientY - panStartRef.current.my),
      });
    }
  };

  const handleCanvasMouseUp = () => {
    if (draggingNodeId) {
      setDraggingNodeId(null);
      onNodesChange(liveNodesRef.current, true);
    }
    if (isPanning) {
      setIsPanning(false);
    }
  };

  const handleNodeMouseDown = (e: React.MouseEvent, node: SchematicNode) => {
    e.stopPropagation();
    onSelectNode(node.id);
    onSelectEdge(null);

    if (toolMode === 'probe') {
      onProbeSignal?.(`${node.label} (${node.config?.baseAddress || node.config?.pinAssignment || 'Active'})`);
      return;
    }

    if (toolMode === 'select') {
      const world = clientToWorld(e.clientX, e.clientY);
      dragOffsetRef.current = {
        dx: world.x - node.x,
        dy: world.y - node.y,
      };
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
      return;
    }

    const newEdge: SchematicEdge = {
      id: `edge_${Date.now().toString(36)}`,
      source: pendingWire.nodeId,
      sourceHandle: pendingWire.pinId,
      target: node.id,
      targetHandle: pin.id,
      signalType: pendingWire.signalType === 'irq' || pin.signalType === 'irq' ? 'irq' : pendingWire.signalType,
      label:
        pendingWire.signalType === 'irq' || pin.signalType === 'irq'
          ? 'IRQ_F2P[0]'
          : undefined,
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
    onDropLibraryBlock(item, world.x - NODE_WIDTH / 2, world.y - 40);
  };

  const handleAutoLayout = () => {
    const arranged = autoArrangeSchematicNodes(nodes, edges);
    onNodesChange(arranged, true);
    setPan({ x: 32, y: 36 });
  };

  const renderedEdges = useMemo(() => routeAllEdgesBezier(nodes, edges), [nodes, edges]);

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
        backgroundImage: 'radial-gradient(#CBD5E1 1.15px, transparent 1.15px)',
        backgroundSize: `${16 * zoom}px ${16 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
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
              ? 'bg-blue-600 text-white'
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
          title="Run Vivado Block Design Synthesis & Bitstream"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[12px] font-medium text-blue-700 hover:bg-blue-50 transition-colors whitespace-nowrap"
        >
          <Play16Regular />
          <span>Vivado Bitstream</span>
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
        <div className="absolute top-3 right-3 z-20 bg-blue-600 text-white text-[11px] font-medium px-2.5 py-1 rounded shadow-xs">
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
        {/* SVG Obstacle-Free Orthogonal Wires Layer */}
        <svg
          className="overflow-visible pointer-events-none"
          style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}
        >
          {renderedEdges.map(({ edge, d, labelX, labelY, color }) => {
            const isSel = selectedEdgeId === edge.id;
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
                {/* Crisp white halo under wires so crossings stay distinct */}
                <path
                  d={d}
                  fill="none"
                  stroke="#F8F9FB"
                  strokeWidth={isSel ? 5 : 4}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <path
                  d={d}
                  fill="none"
                  stroke={isSel ? '#0F172A' : color}
                  strokeWidth={isSel ? 2.6 : 1.75}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {edge.label === 'IRQ_F2P[0]' && (
                  <g transform={`translate(${Math.round(labelX) - 42}, ${Math.round(labelY) - 10})`}>
                    <rect
                      x={-3}
                      y={-1}
                      width={88}
                      height={15}
                      rx={3}
                      fill="#FFFFFF"
                      stroke="#FECACA"
                      strokeWidth={1}
                    />
                    <text
                      x={2}
                      y={10}
                      fontSize="10"
                      fontWeight="600"
                      fill="#DC2626"
                      fontFamily="var(--font-mono)"
                    >
                      IRQ_F2P[0]
                    </text>
                    <rect x={71} y={2} width={10} height={9} rx={1.5} fill="#EF4444" />
                  </g>
                )}
              </g>
            );
          })}

          {pendingWire && mouseWorld && (() => {
            const dx = Math.max(40, Math.abs(mouseWorld.x - pendingWire.x) * 0.5);
            const sx = pendingWire.x;
            const sy = pendingWire.y;
            const tx = mouseWorld.x;
            const ty = mouseWorld.y;
            return (
              <path
                d={`M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`}
                fill="none"
                stroke={SIGNAL_COLORS[pendingWire.signalType] || '#2563EB'}
                strokeWidth={1.75}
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
          const h = getNodeHeight(node);
          const w = node.width || NODE_WIDTH;

          return (
            <div
              key={node.id}
              onMouseDown={(e) => handleNodeMouseDown(e, node)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onSelectNode(node.id);
                onInspectBlock?.(node.id, domain === 'pl' ? 'hw' : 'driver');
              }}
              style={{
                position: 'absolute',
                left: node.x,
                top: node.y,
                width: w,
                height: h,
                borderColor: isSelected ? '#0F172A' : tone.border,
                borderWidth: isSelected ? 2 : 1.25,
              }}
              className="bg-white rounded-md shadow-[0_2px_6px_rgba(15,23,42,0.06)] transition-shadow hover:shadow-[0_4px_10px_rgba(15,23,42,0.1)]"
            >
              {/* Pastel Header with Domain Marker (PL vs PS) */}
              <div
                style={{
                  backgroundColor: tone.headerBg,
                  borderBottomColor: tone.border,
                  height: NODE_HEADER_H,
                }}
                className="px-2 flex items-center justify-between gap-1 rounded-t-[4px] border-b"
              >
                <span className="text-[11.5px] font-semibold text-slate-900 truncate">
                  {node.label}
                </span>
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

              {/* Body */}
              <div
                style={{ height: h - NODE_HEADER_H - NODE_FOOTER_H }}
                className="px-2 py-1 flex flex-col items-center justify-between text-center"
              >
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
                className="px-1.5 border-t border-slate-100 bg-slate-50/90 rounded-b-[4px] flex items-center justify-between gap-1"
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

              {/* Ports */}
              {node.pins.map((pin) => {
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
                    title={`${pin.label} (${pin.direction}, ${pin.signalType})`}
                    style={{
                      position: 'absolute',
                      left: relX - 5,
                      top: relY - 5,
                      width: 10,
                      height: 10,
                      borderColor: color,
                      backgroundColor: isPendingSource ? color : '#FFFFFF',
                    }}
                    className="rounded-xs border-[1.75px] cursor-crosshair hover:scale-125 transition-transform z-10"
                  >
                    {/* Port label positioned slightly above centerline so horizontal wires never clip */}
                    {pin.side === 'left' && (
                      <span
                        className={`absolute right-3 -top-3.5 px-0.5 rounded-xs bg-[#F8F9FB]/80 text-[9.5px] font-mono whitespace-nowrap pointer-events-none max-w-[96px] truncate leading-none ${
                          pin.signalType === 'analog_lvds'
                            ? 'text-slate-800 font-semibold'
                            : 'text-slate-600'
                        }`}
                      >
                        {pin.label}
                      </span>
                    )}
                    {pin.side === 'right' && pin.label !== 'm_axis' && pin.label !== 'm_axi' && (
                      <span className="absolute left-3 -top-3.5 px-0.5 rounded-xs bg-[#F8F9FB]/80 text-[9.5px] font-mono text-slate-600 whitespace-nowrap pointer-events-none leading-none">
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
        <div className="w-[144px] h-[92px] bg-white/95 border border-slate-200 rounded-md p-1.5 shadow-xs pointer-events-none">
          <svg viewBox="0 0 860 540" className="w-full h-full bg-[#F8F9FB] rounded-xs">
            {renderedEdges.map(({ edge, d, color }) => (
              <path key={edge.id} d={d} fill="none" stroke={color} strokeWidth={4} opacity={0.7} />
            ))}
            {nodes.map((n) => (
              <rect
                key={n.id}
                x={n.x}
                y={n.y}
                width={n.width || NODE_WIDTH}
                height={getNodeHeight(n)}
                rx={8}
                fill={HEADER_TONE_STYLES[n.headerTone]?.headerBg || '#BFDBFE'}
                stroke={HEADER_TONE_STYLES[n.headerTone]?.border || '#3B82F6'}
                strokeWidth={4}
              />
            ))}
          </svg>
        </div>

        <div className="inline-flex items-center bg-white border border-slate-200 rounded-md shadow-xs overflow-hidden w-fit">
          <button
            type="button"
            title="Zoom Out (or scroll down)"
            onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))))}
            className="px-2 py-1 text-slate-700 hover:bg-slate-100 border-r border-slate-200"
          >
            <Subtract16Regular />
          </button>
          <button
            type="button"
            title="Reset Zoom"
            onClick={() => {
              setZoom(1);
              setPan({ x: 32, y: 36 });
            }}
            className="px-2.5 py-1 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-100 tabular-nums"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            title="Zoom In (or scroll up)"
            onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.1).toFixed(2))))}
            className="px-2 py-1 text-slate-700 hover:bg-slate-100 border-l border-slate-200"
          >
            <Add16Regular />
          </button>
        </div>
      </div>
    </div>
  );
}
