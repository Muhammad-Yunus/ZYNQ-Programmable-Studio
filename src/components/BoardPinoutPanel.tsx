import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Input,
  Option,
} from '@fluentui/react-components';
import {
  Add16Regular,
  Delete16Regular,
  FullScreenMaximize16Regular,
  Subtract16Regular,
} from '@fluentui/react-icons';
import {
  ALL_ASSIGNABLE_EBAZ_PINS,
  EBAZ_ETHERNET_EMIO_PINS,
  EBAZ_FAN_PINS,
  EBAZ_HEADERS,
  EBAZ_LED_PINS,
  EBAZ_SD_CARD_PINS,
} from '../shared/ebaz4205Pins';
import type { HeaderGroup, PinMapping, SchematicNode } from '../shared/types';

interface BoardPinoutPanelProps {
  projectId: number;
  pins: PinMapping[];
  nodes: SchematicNode[];
  onSavePins: (nextPins: PinMapping[]) => Promise<void>;
}

const STAGE_W = 1000;
const STAGE_H = 660;

const JTAG_ROWS = [
  ['NC', 'GND'],
  ['NC', 'GND'],
  ['TDI', 'GND'],
  ['TDO', 'GND'],
  ['TCK', 'GND'],
  ['TMS', 'GND'],
  ['Vref', 'GND'],
];

export default function BoardPinoutPanel({
  projectId,
  pins,
  nodes,
  onSavePins,
}: BoardPinoutPanelProps) {
  const stageViewportRef = useRef<HTMLDivElement>(null);
  const [modalViewportEl, setModalViewportEl] = useState<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(560);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [modalZoomFactor, setModalZoomFactor] = useState(1);
  const [zoomOpen, setZoomOpen] = useState(false);
  const zoomFactorRef = useRef(zoomFactor);
  zoomFactorRef.current = zoomFactor;
  const modalZoomFactorRef = useRef(modalZoomFactor);
  modalZoomFactorRef.current = modalZoomFactor;
  const panDragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const [showAssignForm, setShowAssignForm] = useState(false);
  const [selectedPinToAdd, setSelectedPinToAdd] = useState<string>('H18');
  const [selectedNodeForPin, setSelectedNodeForPin] = useState<string>(nodes[0]?.id || 'board_io');
  const [signalLabel, setSignalLabel] = useState<string>('GPIO_DATA1_0');
  const [ioStandard, setIoStandard] = useState<string>('LVCMOS33');
  const [direction, setDirection] = useState<'in' | 'out' | 'inout'>('out');

  useEffect(() => {
    const el = stageViewportRef.current;
    if (!el) return;
    let rafId = 0;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 120) {
        setContainerWidth((prev) => (Math.abs(w - prev) >= 2 ? w : prev));
      }
    };
    measure();
    const ro = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = stageViewportRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rawDelta =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
      const clampedDelta = Math.max(-180, Math.min(180, rawDelta));
      const factor = Math.exp(-clampedDelta * 0.0018);

      const prevZoom = zoomFactorRef.current;
      const nextZoom = Math.min(2.5, Math.max(0.6, Number((prevZoom * factor).toFixed(3))));
      if (nextZoom === prevZoom) return;

      const rect = el.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const ratio = nextZoom / prevZoom;
      const nextScrollLeft = Math.max(0, (el.scrollLeft + offsetX) * ratio - offsetX);
      const nextScrollTop = Math.max(0, (el.scrollTop + offsetY) * ratio - offsetY);

      zoomFactorRef.current = nextZoom;
      setZoomFactor(nextZoom);
      requestAnimationFrame(() => {
        el.scrollLeft = nextScrollLeft;
        el.scrollTop = nextScrollTop;
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!modalViewportEl) return;
    const el = modalViewportEl;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rawDelta =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
      const clampedDelta = Math.max(-180, Math.min(180, rawDelta));
      const factor = Math.exp(-clampedDelta * 0.0018);

      const prevZoom = modalZoomFactorRef.current;
      const nextZoom = Math.min(2.4, Math.max(0.6, Number((prevZoom * factor).toFixed(3))));
      if (nextZoom === prevZoom) return;

      const rect = el.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const ratio = nextZoom / prevZoom;
      const nextScrollLeft = Math.max(0, (el.scrollLeft + offsetX) * ratio - offsetX);
      const nextScrollTop = Math.max(0, (el.scrollTop + offsetY) * ratio - offsetY);

      modalZoomFactorRef.current = nextZoom;
      setModalZoomFactor(nextZoom);
      requestAnimationFrame(() => {
        el.scrollLeft = nextScrollLeft;
        el.scrollTop = nextScrollTop;
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [modalViewportEl]);

  const activePinMap = useMemo(() => {
    const map = new Map<string, PinMapping>();
    for (const p of pins) {
      map.set(p.ebazPin.toUpperCase(), p);
    }
    return map;
  }, [pins]);

  const togglePin = async (
    ebazPin: string,
    headerGroup: HeaderGroup,
    defaultSignal?: string
  ) => {
    const existing = activePinMap.get(ebazPin.toUpperCase());
    if (existing) {
      await onSavePins(pins.filter((p) => p.ebazPin.toUpperCase() !== ebazPin.toUpperCase()));
      return;
    }
    const newPin: PinMapping = {
      projectId,
      nodeId: nodes[0]?.id || 'board_io',
      signalName: defaultSignal || `${headerGroup}_${ebazPin}`,
      ebazPin,
      headerGroup,
      ioStandard: ebazPin === 'F19' || ebazPin === 'F20' ? 'LVDS_25' : 'LVCMOS33',
      direction: headerGroup === 'DATA1' || headerGroup === 'PL_XTAL' ? 'in' : 'out',
    };
    await onSavePins([...pins, newPin]);
  };

  const handleAddMapping = async () => {
    if (!selectedPinToAdd || !signalLabel.trim()) return;
    const opt = ALL_ASSIGNABLE_EBAZ_PINS.find((o) => o.pin === selectedPinToAdd);
    const filtered = pins.filter((p) => p.ebazPin.toUpperCase() !== selectedPinToAdd.toUpperCase());
    await onSavePins([
      ...filtered,
      {
        projectId,
        nodeId: selectedNodeForPin || nodes[0]?.id || 'board_io',
        signalName: signalLabel.trim(),
        ebazPin: selectedPinToAdd,
        headerGroup: opt?.headerGroup || 'DATA1',
        ioStandard,
        direction,
      },
    ]);
    setShowAssignForm(false);
  };

  const activeSummaryItems = useMemo(() => {
    const f19 = activePinMap.get('F19');
    const f20 = activePinMap.get('F20');
    const items: Array<{ key: string; text: string; pinsToRemove: string[] }> = [];
    const consumed = new Set<string>();

    if (f19 && f20) {
      consumed.add('F19');
      consumed.add('F20');
      items.push({
        key: 'F19/F20',
        text: 'F19 / F20: DATA1_LVDS (ADC In)',
        pinsToRemove: ['F19', 'F20'],
      });
    }

    for (const p of pins) {
      if (consumed.has(p.ebazPin.toUpperCase())) continue;
      items.push({
        key: `${p.ebazPin}-${p.signalName}`,
        text: `${p.ebazPin}: ${p.signalName}`,
        pinsToRemove: [p.ebazPin],
      });
    }
    return items;
  }, [activePinMap, pins]);

  const cardClass = (hasActive = false) =>
    `bg-white/95 rounded-[4px] border overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.08)] ${
      hasActive ? 'border-blue-500' : 'border-slate-300'
    }`;

  const cardHeaderClass = (hasActive = false) =>
    `px-1.5 py-[2px] border-b text-[9px] font-semibold leading-tight flex items-center justify-between ${
      hasActive
        ? 'bg-blue-50 border-blue-200 text-blue-900'
        : 'bg-slate-50 border-slate-200 text-slate-800'
    }`;

  // Canonical 1000x660 stage scaled uniformly so PCB + SVG arrows + HTML overlays ALWAYS stay locked
  const renderScaledOverlayStage = (scale: number, markerSuffix: string) => {
    const ethActive = EBAZ_ETHERNET_EMIO_PINS.some((p) => activePinMap.has(p.pin));
    const ledActive = EBAZ_LED_PINS.some((p) => activePinMap.has(p.pin));
    const sdActive = EBAZ_SD_CARD_PINS.some((p) => activePinMap.has(p.pin));
    const fanActive = EBAZ_FAN_PINS.some((p) => activePinMap.has(p.pin));
    const xtalActive = activePinMap.has('N18');
    const btnActive = activePinMap.has('MIO20') || activePinMap.has('MIO32');

    const anchorDots: Array<[number, number]> = [
      [354, 180], // RJ45 Ethernet
      [414, 178], // LEDs
      [430, 182], // S2/S3
      [458, 190], // UART 4-pin header
      [552, 188], // MicroSD slot
      [632, 180], // FAN J5/J3 sockets
      [601, 265], // JTAG 2x7 header
      [556, 344], // RTC DS1307
      [402, 342], // PL XTAL 50MHz
      [726, 413], // Molex 6-pin 12V
      [318, 434], // DATA3 header
      [463, 434], // DATA2 header
      [604, 434], // DATA1 header
    ];

    const leaderPaths = [
      'M 178 164 L 270 164 L 354 180', // Ethernet GMII -> RJ45
      'M 242 74 L 242 128 L 414 178', // LEDS -> PCB LEDs
      'M 340 74 L 340 124 L 430 182', // S2/S3 -> Buttons
      'M 464 78 L 464 130 L 458 190', // UART -> 4-pin UART header
      'M 612 124 L 612 138 L 552 188', // SD Card -> MicroSD slot
      'M 748 96 L 748 128 L 632 180', // FAN Socket -> J5/J3
      'M 822 192 L 718 192 L 601 265', // JTAG -> Black 2x7 header
      'M 822 326 L 636 326 L 556 344', // RTC DS1307 -> RTC IC
      'M 822 428 L 774 428 L 726 413', // 12V Power -> Molex 6-pin
      'M 178 360 L 292 360 L 402 342', // PL XTAL 50MHz -> N18 pad
      'M 169 508 L 169 492 L 318 434', // DATA3
      'M 500 508 L 500 492 L 463 434', // DATA2
      'M 831 508 L 831 492 L 604 434', // DATA1
    ];

    return (
      <div
        style={{
          width: Math.round(STAGE_W * scale),
          height: Math.round(STAGE_H * scale),
          position: 'relative',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: STAGE_W,
            height: STAGE_H,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            position: 'absolute',
            left: 0,
            top: 0,
          }}
          className="bg-[#F8F9FB] select-none overflow-hidden"
        >
          {/* Perspective EBAZ4205 PCB Photo locked to exact 2433:1370 aspect ratio inside 1000x660 */}
          <img
            src="/assets/ebaz4205-board.jpg"
            alt="EBAZ4205 Zynq-7010 Board"
            referrerPolicy="no-referrer"
            style={{
              position: 'absolute',
              left: 195,
              top: 142,
              width: 610,
              height: 344,
            }}
            className="object-fill rounded-[4px] border border-slate-200 shadow-xs pointer-events-none z-0"
          />

          {/* Unified Theme SVG Leader Lines & Pin Anchor Dots */}
          <svg
            viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
            className="absolute inset-0 w-full h-full pointer-events-none z-10"
          >
            <defs>
              <marker
                id={`ebaz-arrow-${markerSuffix}`}
                viewBox="0 0 10 10"
                refX="7"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#2563EB" />
              </marker>
            </defs>

            {leaderPaths.map((d, i) => (
              <g key={i}>
                <path
                  d={d}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeOpacity="0.85"
                  strokeWidth="3.6"
                  strokeLinejoin="round"
                />
                <path
                  d={d}
                  fill="none"
                  stroke="#2563EB"
                  strokeWidth="1.65"
                  strokeLinejoin="round"
                  markerEnd={`url(#ebaz-arrow-${markerSuffix})`}
                />
              </g>
            ))}

            {anchorDots.map(([cx, cy], idx) => (
              <circle
                key={idx}
                cx={cx}
                cy={cy}
                r="3"
                fill="#2563EB"
                stroke="#FFFFFF"
                strokeWidth="1.2"
              />
            ))}
          </svg>

          {/* 1. LEFT TOP: Ethernet GMII via EMIO (x: 10..178, y: 12..312) */}
          <div style={{ left: 10, top: 12, width: 168 }} className={`absolute z-20 ${cardClass(ethActive)}`}>
            <div className={cardHeaderClass(ethActive)}>
              <span>Ethernet GMII (EMIO)</span>
              <span className="font-mono text-[8px] text-slate-500">PHY</span>
            </div>
            <div className="p-1 space-y-[2px]">
              {EBAZ_ETHERNET_EMIO_PINS.map((ep) => {
                const mapped = activePinMap.get(ep.pin);
                return (
                  <div
                    key={ep.pin}
                    className="flex items-center justify-between gap-1 text-[8.5px] leading-none"
                  >
                    <span
                      className={`truncate ${
                        ep.signal === 'PHY CLK' ? 'text-red-600 font-semibold' : 'text-slate-700'
                      }`}
                    >
                      {ep.signal}
                    </span>
                    <button
                      type="button"
                      onClick={() => void togglePin(ep.pin, 'EMIO_ETH', ep.signal)}
                      title={
                        mapped
                          ? `${ep.pin}: ${mapped.signalName} (${mapped.ioStandard}) — Click to unassign`
                          : `Assign ${ep.pin} (${ep.signal})`
                      }
                      className={`w-[28px] h-[13px] rounded-[2px] font-mono text-[8px] text-white flex items-center justify-center shrink-0 transition-colors ${
                        mapped
                          ? 'bg-blue-600 ring-1 ring-blue-800 font-bold'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      {ep.pin}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 2. LEFT LOWER: PL XTAL 50MHz (x: 10..178, y: 332..392) */}
          <div style={{ left: 10, top: 332, width: 168 }} className={`absolute z-20 ${cardClass(xtalActive)}`}>
            <div className={cardHeaderClass(xtalActive)}>
              <span>PL Oscillator</span>
              <span className="font-mono text-[8px] text-slate-500">CLK</span>
            </div>
            <button
              type="button"
              onClick={() => void togglePin('N18', 'PL_XTAL', 'PL_XTAL_50MHz (Clock)')}
              title="Click to toggle PL_XTAL_50MHz (N18) constraint"
              className="w-full px-1.5 py-1 flex items-center justify-between text-[9px] hover:bg-blue-50/60 transition-colors"
            >
              <span className="font-medium text-slate-800">PL XTAL 50MHz</span>
              <span
                className={`px-1.5 py-[1px] rounded-[2px] font-mono text-[8.5px] text-white font-semibold ${
                  xtalActive ? 'bg-blue-600' : 'bg-emerald-600'
                }`}
              >
                N18
              </span>
            </button>
          </div>

          {/* 3. TOP MARGIN: LEDS (x: 204..280, y: 12..74) */}
          <div style={{ left: 204, top: 12, width: 76 }} className={`absolute z-20 ${cardClass(ledActive)}`}>
            <div className={cardHeaderClass(ledActive)}>
              <span>LEDS</span>
              <span className="font-mono text-[8px] text-slate-500">PL</span>
            </div>
            <div className="p-1 space-y-1">
              {EBAZ_LED_PINS.map((led) => {
                const mapped = activePinMap.get(led.pin);
                const isRed = led.color === 'Red';
                return (
                  <button
                    key={led.pin}
                    type="button"
                    onClick={() => void togglePin(led.pin, 'LED', `LED_${led.color} (Status)`)}
                    title={
                      mapped
                        ? `${led.pin}: ${mapped.signalName} — Click to unassign`
                        : `Assign LED ${led.color} (${led.pin})`
                    }
                    className={`w-full h-[15px] rounded-[2px] font-mono text-[8.5px] text-white flex items-center justify-between px-1.5 transition-all ${
                      isRed ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    } ${mapped ? 'ring-2 ring-blue-600 font-bold' : ''}`}
                  >
                    <span className="text-[7.5px] opacity-90">{led.color}</span>
                    <span>{led.pin}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. TOP MARGIN: S2 & S3 Buttons (x: 292..386, y: 12..74) */}
          <div style={{ left: 292, top: 12, width: 94 }} className={`absolute z-20 ${cardClass(btnActive)}`}>
            <div className={cardHeaderClass(btnActive)}>
              <span>Buttons</span>
              <span className="font-mono text-[8px] text-slate-500">MIO</span>
            </div>
            <div className="p-1 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => void togglePin('MIO20', 'SD', 'BTN_S2')}
                className={`py-1 rounded-[2px] font-mono text-[8px] border transition-colors ${
                  activePinMap.has('MIO20')
                    ? 'bg-blue-600 text-white border-blue-700 font-bold'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                S2 · M20
              </button>
              <button
                type="button"
                onClick={() => void togglePin('MIO32', 'SD', 'BTN_S3')}
                className={`py-1 rounded-[2px] font-mono text-[8px] border transition-colors ${
                  activePinMap.has('MIO32')
                    ? 'bg-blue-600 text-white border-blue-700 font-bold'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                S3 · M32
              </button>
            </div>
          </div>

          {/* 5. TOP MARGIN: UART Console J7 (x: 398..532, y: 12..78) */}
          <div style={{ left: 398, top: 12, width: 134 }} className={`absolute z-20 ${cardClass(false)}`}>
            <div className={cardHeaderClass(false)}>
              <span>UART Console (J7)</span>
              <span className="font-mono text-[8px] text-slate-500">PS</span>
            </div>
            <div className="p-1 grid grid-cols-4 gap-0.5 text-[7.5px] font-mono text-center">
              <div className="bg-red-50 text-red-700 border border-red-200 rounded-[2px] py-0.5 font-semibold">
                VCC
              </div>
              <div className="bg-blue-50 text-blue-800 border border-blue-200 rounded-[2px] py-0.5">
                RX·25
              </div>
              <div className="bg-blue-50 text-blue-800 border border-blue-200 rounded-[2px] py-0.5">
                TX·24
              </div>
              <div className="bg-slate-700 text-white rounded-[2px] py-0.5">GND</div>
            </div>
          </div>

          {/* 6. TOP MARGIN: SD Card Socket (x: 544..678, y: 8..124) */}
          <div style={{ left: 544, top: 8, width: 134 }} className={`absolute z-20 ${cardClass(sdActive)}`}>
            <div className={cardHeaderClass(sdActive)}>
              <span>SD Card Socket</span>
              <span className="font-mono text-[8px] text-slate-500">SDIO0</span>
            </div>
            <div className="p-1 space-y-[1.5px]">
              {EBAZ_SD_CARD_PINS.map((sd) => {
                const mapped = activePinMap.get(sd.pin);
                return (
                  <button
                    key={sd.pin}
                    type="button"
                    onClick={() => void togglePin(sd.pin, 'SD', `SD_${sd.signal}`)}
                    className={`w-full flex justify-between gap-1 text-[8px] leading-tight px-1 rounded-[2px] hover:bg-blue-50 ${
                      mapped ? 'bg-blue-600 text-white font-bold' : 'text-slate-700'
                    }`}
                  >
                    <span className={mapped ? 'text-white' : 'text-slate-600'}>{sd.signal}</span>
                    <span className="font-mono">{sd.pin}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 7. TOP MARGIN: FAN Socket J5/J3 (x: 690..808, y: 12..96) */}
          <div style={{ left: 690, top: 12, width: 118 }} className={`absolute z-20 ${cardClass(fanActive)}`}>
            <div className={cardHeaderClass(fanActive)}>
              <span>FAN Socket</span>
              <span className="font-mono text-[8px] text-slate-500">J5/J3</span>
            </div>
            <div className="p-1 space-y-[3px] text-[8px]">
              <div className="grid grid-cols-3 text-center font-semibold text-slate-600 leading-none">
                <span />
                <span>J5</span>
                <span>J3</span>
              </div>
              <div className="grid grid-cols-3 items-center gap-1">
                <span className="text-slate-600 text-[7.5px]">SPD</span>
                {EBAZ_FAN_PINS.slice(0, 2).map((fp) => {
                  const mapped = activePinMap.get(fp.pin);
                  return (
                    <button
                      key={fp.pin}
                      type="button"
                      onClick={() => void togglePin(fp.pin, 'DATA3', `FAN_${fp.signal}`)}
                      className={`h-[14px] rounded-[2px] font-mono text-[8px] text-white flex items-center justify-center ${
                        mapped
                          ? 'bg-blue-600 ring-1 ring-blue-800 font-bold'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      {fp.pin}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-3 items-center gap-1">
                <span className="text-slate-600 text-[7.5px]">PWM</span>
                {EBAZ_FAN_PINS.slice(2, 4).map((fp) => {
                  const mapped = activePinMap.get(fp.pin);
                  return (
                    <button
                      key={fp.pin}
                      type="button"
                      onClick={() => void togglePin(fp.pin, 'DATA3', `FAN_${fp.signal}`)}
                      className={`h-[14px] rounded-[2px] font-mono text-[8px] text-white flex items-center justify-center ${
                        mapped
                          ? 'bg-blue-600 ring-1 ring-blue-800 font-bold'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      {fp.pin}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 8. RIGHT COLUMN: JTAG 2x7 Header (x: 822..990, y: 120..268) */}
          <div style={{ left: 822, top: 120, width: 168 }} className={`absolute z-20 ${cardClass(false)}`}>
            <div className={cardHeaderClass(false)}>
              <span>JTAG Debug Header</span>
              <span className="font-mono text-[8px] text-slate-500">2×7</span>
            </div>
            <div className="p-1.5 space-y-[2.5px] text-[8.5px]">
              {JTAG_ROWS.map(([sig, gnd], idx) => (
                <div key={idx} className="grid grid-cols-2 gap-1 font-mono leading-tight">
                  <span
                    className={`px-1 rounded-[2px] text-center ${
                      sig === 'Vref'
                        ? 'bg-red-600 text-white font-semibold'
                        : sig === 'NC'
                        ? 'bg-slate-100 text-slate-500'
                        : 'bg-blue-50 text-blue-800 font-semibold'
                    }`}
                  >
                    {sig}
                  </span>
                  <span className="px-1 rounded-[2px] bg-slate-600 text-white text-center">
                    {gnd}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 9. RIGHT COLUMN: RTC DS1307 (x: 822..990, y: 286..364) */}
          <div style={{ left: 822, top: 286, width: 168 }} className={`absolute z-20 ${cardClass(false)}`}>
            <div className={cardHeaderClass(false)}>
              <span>RTC DS1307</span>
              <span className="font-mono text-[8px] text-slate-500">I2C0</span>
            </div>
            <div className="p-1.5 space-y-1 text-[8.5px] font-mono">
              <div className="flex justify-between items-center px-1 py-0.5 rounded-[2px] bg-slate-50 border border-slate-200">
                <span className="text-blue-700 font-semibold">SCL</span>
                <span className="text-slate-800">MIO26</span>
              </div>
              <div className="flex justify-between items-center px-1 py-0.5 rounded-[2px] bg-slate-50 border border-slate-200">
                <span className="text-blue-700 font-semibold">SDA</span>
                <span className="text-slate-800">MIO27</span>
              </div>
            </div>
          </div>

          {/* 10. RIGHT COLUMN: 12V Power Molex 6-Pin (x: 822..990, y: 384..468) */}
          <div style={{ left: 822, top: 384, width: 168 }} className={`absolute z-20 ${cardClass(false)}`}>
            <div className={cardHeaderClass(false)}>
              <span>12V Power (Molex)</span>
              <span className="font-mono text-[8px] text-slate-500">2×3</span>
            </div>
            <div className="p-1.5 grid grid-cols-3 gap-1 text-[8px] font-mono text-center">
              <div className="rounded-[2px] bg-slate-600 text-white py-1">GND</div>
              <div className="rounded-[2px] bg-slate-600 text-white py-1">GND</div>
              <div className="rounded-[2px] bg-slate-600 text-white py-1">GND</div>
              <div className="rounded-[2px] bg-red-600 text-white py-1 font-semibold">+12V</div>
              <div className="rounded-[2px] bg-red-600 text-white py-1 font-semibold">+12V</div>
              <div className="rounded-[2px] bg-red-600 text-white py-1 font-semibold">+12V</div>
            </div>
          </div>

          {/* 11. BOTTOM ROW: DATA3, DATA2, DATA1 Interactive Header Overlays (x: 10..990, y: 508..646) */}
          <div
            style={{ left: 10, right: 10, top: 508 }}
            className="absolute grid grid-cols-3 gap-3 z-20"
          >
            {EBAZ_HEADERS.map((hdr) => {
              const hasActive = pins.some((p) => p.headerGroup === hdr.id);
              return (
                <div key={hdr.id} className={cardClass(hasActive)}>
                  <div className={cardHeaderClass(hasActive)}>
                    <span>{hdr.name} (2×10)</span>
                    {hasActive ? (
                      <span className="text-[8px] text-blue-700 font-semibold">• Mapped</span>
                    ) : (
                      <span className="font-mono text-[8px] text-slate-500">PL IO</span>
                    )}
                  </div>

                  <div className="px-1.5 py-1.5 space-y-[3px]">
                    {/* Top differential pair labels */}
                    <div className="grid grid-cols-10 gap-[2px] text-center font-mono text-[6.5px] text-blue-700/80 leading-none">
                      {hdr.topRow.map((cell, i) => (
                        <span key={i}>{cell.diffTop || ''}</span>
                      ))}
                    </div>

                    {/* Top & Bottom pin rows */}
                    {[hdr.topRow, hdr.bottomRow].map((row, rIdx) => (
                      <div key={rIdx} className="grid grid-cols-10 gap-[2px]">
                        {row.map((cell, cIdx) => {
                          const mapped =
                            cell.kind === 'gpio' ? activePinMap.get(cell.pin) : undefined;
                          const bgClass =
                            cell.kind === 'pwr'
                              ? 'bg-red-600 text-white'
                              : cell.kind === 'gnd'
                              ? 'bg-slate-600 text-white'
                              : cell.kind === 'nc'
                              ? 'bg-slate-100 text-slate-500 border border-slate-200'
                              : mapped
                              ? 'bg-blue-600 text-white ring-1 ring-blue-800 font-bold z-10'
                              : 'bg-emerald-600 text-white hover:bg-emerald-700';

                          return (
                            <button
                              key={`${rIdx}-${cIdx}`}
                              type="button"
                              disabled={cell.kind !== 'gpio'}
                              onClick={() =>
                                cell.kind === 'gpio' && void togglePin(cell.pin, hdr.id)
                              }
                              title={
                                cell.kind === 'gpio'
                                  ? mapped
                                    ? `${hdr.id} ${cell.pin}: ${mapped.signalName} (${mapped.ioStandard}) — Click to unassign`
                                    : `${hdr.id} ${cell.pin} (${cell.diffTop || cell.diffBottom || 'GPIO'}) — Click to assign`
                                  : cell.pin
                              }
                              className={`h-[16px] text-[7.5px] font-mono leading-none flex items-center justify-center rounded-[2px] transition-colors ${bgClass}`}
                            >
                              {cell.pin}
                            </button>
                          );
                        })}
                      </div>
                    ))}

                    {/* Bottom differential pair labels */}
                    <div className="grid grid-cols-10 gap-[2px] text-center font-mono text-[6.5px] text-blue-700/80 leading-none">
                      {hdr.bottomRow.map((cell, i) => (
                        <span key={i}>{cell.diffBottom || ''}</span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const fitScale = Math.max(0.42, (containerWidth - 20) / STAGE_W);
  const effectiveScale = fitScale * zoomFactor;

  return (
    <div className="p-2.5 space-y-2.5 text-[12px] bg-white">
      {/* Toolbar & Zoom Controls */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-emerald-600 inline-block" />
            <span>Available</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-blue-600 inline-block" />
            <span>Mapped</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-red-600 inline-block" />
            <span>Power</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-slate-600 inline-block" />
            <span>GND</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center bg-[#F8F9FB] border border-slate-200 rounded overflow-hidden">
            <button
              type="button"
              title="Zoom Out Pinout Overlay (or scroll down)"
              onClick={() => setZoomFactor((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
              className="px-1.5 py-1 text-slate-700 hover:bg-slate-200/70 border-r border-slate-200"
            >
              <Subtract16Regular />
            </button>
            <button
              type="button"
              title="Fit to Panel Width"
              onClick={() => setZoomFactor(1)}
              className="px-2 py-0.5 text-[11px] font-mono font-medium text-slate-700 hover:bg-slate-200/70 tabular-nums"
            >
              {Math.round(zoomFactor * 100)}%
            </button>
            <button
              type="button"
              title="Zoom In Pinout Overlay (or scroll up)"
              onClick={() => setZoomFactor((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
              className="px-1.5 py-1 text-slate-700 hover:bg-slate-200/70 border-l border-slate-200"
            >
              <Add16Regular />
            </button>
          </div>

          <Button
            size="small"
            appearance="outline"
            icon={<FullScreenMaximize16Regular />}
            onClick={() => {
              setModalZoomFactor(1);
              setZoomOpen(true);
            }}
          >
            Expand
          </Button>
        </div>
      </div>

      {/* Proportionally Scaled Pinout Overlay Viewport (scroll wheel zooms, drag pans) */}
      <div
        ref={stageViewportRef}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          const el = stageViewportRef.current;
          if (!el) return;
          panDragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            scrollLeft: el.scrollLeft,
            scrollTop: el.scrollTop,
          };
        }}
        onMouseMove={(e) => {
          if (!panDragRef.current.active || !stageViewportRef.current) return;
          stageViewportRef.current.scrollLeft =
            panDragRef.current.scrollLeft - (e.clientX - panDragRef.current.startX);
          stageViewportRef.current.scrollTop =
            panDragRef.current.scrollTop - (e.clientY - panDragRef.current.startY);
        }}
        onMouseUp={() => {
          panDragRef.current.active = false;
        }}
        onMouseLeave={() => {
          panDragRef.current.active = false;
        }}
        className="border border-slate-200 rounded-md bg-[#F8F9FB] overflow-auto p-1.5 cursor-grab active:cursor-grabbing"
      >
        {renderScaledOverlayStage(effectiveScale, 'inline')}
      </div>

      {/* Compact Active Pins Summary */}
      <div className="pt-1.5 border-t border-slate-200 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            {activeSummaryItems.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                Click any green pin square on the EBAZ4205 overlay above to map an XDC pin constraint.
              </div>
            ) : (
              activeSummaryItems.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center gap-1.5 text-[11px] text-slate-900"
                >
                  <span className="text-slate-400">•</span>
                  <span className="font-mono font-semibold">{item.text.split(':')[0]}:</span>
                  <span>{item.text.split(':').slice(1).join(':')}</span>
                  <span className="text-slate-400">•</span>
                  <span className="text-emerald-700 font-medium">Active</span>
                  <button
                    type="button"
                    onClick={() => {
                      void onSavePins(
                        pins.filter(
                          (p) => !item.pinsToRemove.includes(p.ebazPin.toUpperCase())
                        )
                      );
                    }}
                    title="Unassign pin"
                    className="text-slate-400 hover:text-red-600 ml-0.5"
                  >
                    <Delete16Regular className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          <Button
            size="small"
            appearance="subtle"
            icon={<Add16Regular />}
            onClick={() => setShowAssignForm((v) => !v)}
          >
            {showAssignForm ? 'Close' : 'Custom Pin'}
          </Button>
        </div>

        {showAssignForm && (
          <div className="p-2 bg-[#F8F9FB] border border-slate-200 rounded-md space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <Dropdown
                size="small"
                value={selectedPinToAdd}
                selectedOptions={[selectedPinToAdd]}
                onOptionSelect={(_, d) => {
                  if (d.optionValue) {
                    setSelectedPinToAdd(d.optionValue);
                    const opt = ALL_ASSIGNABLE_EBAZ_PINS.find((o) => o.pin === d.optionValue);
                    if (opt) setIoStandard(opt.defaultIoStandard);
                  }
                }}
              >
                {ALL_ASSIGNABLE_EBAZ_PINS.map((opt) => (
                  <Option key={opt.pin} value={opt.pin}>
                    {opt.label}
                  </Option>
                ))}
              </Dropdown>

              <Input
                size="small"
                value={signalLabel}
                onChange={(_, d) => setSignalLabel(d.value)}
                placeholder="Signal name"
              />

              <Dropdown
                size="small"
                value={ioStandard}
                selectedOptions={[ioStandard]}
                onOptionSelect={(_, d) => d.optionValue && setIoStandard(d.optionValue)}
              >
                <Option value="LVCMOS33">LVCMOS33</Option>
                <Option value="LVDS_25">LVDS_25</Option>
                <Option value="LVCMOS25">LVCMOS25</Option>
              </Dropdown>

              <Dropdown
                size="small"
                value={direction}
                selectedOptions={[direction]}
                onOptionSelect={(_, d) => {
                  if (d.optionValue === 'in' || d.optionValue === 'out' || d.optionValue === 'inout') {
                    setDirection(d.optionValue);
                  }
                }}
              >
                <Option value="in">Input</Option>
                <Option value="out">Output</Option>
                <Option value="inout">Inout</Option>
              </Dropdown>
            </div>

            <div className="flex items-center justify-between gap-2">
              <Dropdown
                size="small"
                value={nodes.find((n) => n.id === selectedNodeForPin)?.label || 'Board IO'}
                selectedOptions={[selectedNodeForPin]}
                onOptionSelect={(_, d) => d.optionValue && setSelectedNodeForPin(d.optionValue)}
                style={{ flex: 1 }}
              >
                {nodes.map((n) => (
                  <Option key={n.id} value={n.id}>
                    {n.label}
                  </Option>
                ))}
              </Dropdown>

              <Button
                size="small"
                appearance="primary"
                icon={<Add16Regular />}
                onClick={() => void handleAddMapping()}
              >
                Map Pin
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Expanded Full-Width Interactive Pinout Dialog */}
      <Dialog open={zoomOpen} onOpenChange={(_, data) => setZoomOpen(data.open)}>
        <DialogSurface style={{ maxWidth: '96vw', width: '1060px' }}>
          <DialogBody>
            <DialogTitle>
              <div className="flex items-center justify-between gap-2">
                <span>EBAZ4205 (XC7Z010-CLG400) Interactive Pin Mapping Overlay</span>
                <div className="inline-flex items-center bg-[#F8F9FB] border border-slate-200 rounded overflow-hidden font-normal">
                  <button
                    type="button"
                    title="Zoom Out (or scroll down)"
                    onClick={() =>
                      setModalZoomFactor((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))
                    }
                    className="px-1.5 py-1 text-slate-700 hover:bg-slate-200/70 border-r border-slate-200"
                  >
                    <Subtract16Regular />
                  </button>
                  <button
                    type="button"
                    title="Reset Zoom"
                    onClick={() => setModalZoomFactor(1)}
                    className="px-2 py-0.5 text-[11px] font-mono text-slate-700 hover:bg-slate-200/70 tabular-nums"
                  >
                    {Math.round(modalZoomFactor * 100)}%
                  </button>
                  <button
                    type="button"
                    title="Zoom In (or scroll up)"
                    onClick={() =>
                      setModalZoomFactor((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))
                    }
                    className="px-1.5 py-1 text-slate-700 hover:bg-slate-200/70 border-l border-slate-200"
                  >
                    <Add16Regular />
                  </button>
                </div>
              </div>
            </DialogTitle>
            <DialogContent
              ref={setModalViewportEl}
              className="overflow-auto max-h-[78vh] flex justify-center bg-[#F8F9FB] p-2 rounded border border-slate-200"
            >
              {renderScaledOverlayStage(0.98 * modalZoomFactor, 'modal')}
            </DialogContent>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
