import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

const STAGE_W = 860;
const STAGE_H = 526;
const RIGHT_COL_TOP = 132;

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
  const inlineRightColRef = useRef<HTMLDivElement>(null);
  const [rightAnchorYs, setRightAnchorYs] = useState({ jtag: 194, rtc: 298, pwr: 368 });

  useLayoutEffect(() => {
    const col = inlineRightColRef.current;
    if (!col) return;
    const measure = () => {
      const cards = col.children;
      if (cards.length < 3) return;
      const mid = (el: Element) => {
        const h = el as HTMLElement;
        return Math.round(RIGHT_COL_TOP + h.offsetTop + h.offsetHeight / 2);
      };
      const next = { jtag: mid(cards[0]), rtc: mid(cards[1]), pwr: mid(cards[2]) };
      setRightAnchorYs((prev) =>
        prev.jtag === next.jtag && prev.rtc === next.rtc && prev.pwr === next.pwr ? prev : next
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(col);
    Array.from(col.children).forEach((child) => ro.observe(child));
    const fontsReady = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready;
    if (fontsReady) {
      void fontsReady.then(measure);
    }
    return () => ro.disconnect();
  }, []);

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
      ioStandard: 'LVCMOS33',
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
    return pins.map((p) => ({
      key: `${p.ebazPin}-${p.signalName}-${p.nodeId}`,
      text: `${p.ebazPin}: ${p.signalName}`,
      pinsToRemove: [p.ebazPin.toUpperCase()],
    }));
  }, [pins]);

  const cardClass = (hasActive = false) =>
    `bg-white/95 rounded-[4px] border overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.08)] ${
      hasActive ? 'border-blue-500' : 'border-slate-300'
    }`;

  const cardHeaderClass = (hasActive = false) =>
    `px-1.5 py-[1px] border-b text-[8.5px] font-semibold leading-tight flex items-center justify-between ${
      hasActive
        ? 'bg-blue-50 border-blue-200 text-blue-900'
        : 'bg-slate-50 border-slate-200 text-slate-800'
    }`;

  // Canonical compact 860x526 stage scaled uniformly so PCB + SVG arrows + HTML overlays stay locked
  const renderScaledOverlayStage = (scale: number, markerSuffix: string) => {
    const ethActive = EBAZ_ETHERNET_EMIO_PINS.some((p) => activePinMap.has(p.pin));
    const ledActive = EBAZ_LED_PINS.some((p) => activePinMap.has(p.pin));
    const sdActive = EBAZ_SD_CARD_PINS.some((p) => activePinMap.has(p.pin));
    const fanActive = EBAZ_FAN_PINS.some((p) => activePinMap.has(p.pin));
    const xtalActive = activePinMap.has('N18');
    const btnActive = activePinMap.has('MIO20') || activePinMap.has('MIO32');

    const anchorDots: Array<[number, number]> = [
      [295, 141], // RJ45 Ethernet
      [350, 139], // LEDs
      [365, 143], // S2/S3
      [391, 150], // UART 4-pin header
      [478, 149], // MicroSD slot
      [552, 141], // FAN J5/J3 sockets
      [523, 220], // JTAG 2x7 header
      [482, 293], // RTC DS1307
      [339, 291], // PL XTAL 50MHz
      [639, 356], // Molex 6-pin 12V
      [262, 376], // DATA3 header
      [396, 376], // DATA2 header
      [526, 376], // DATA1 header
    ];

    const leaderPaths = [
      'M 138 141 L 295 141', // Ethernet GMII -> RJ45
      'M 193 94 L 193 108 L 350 139', // LEDS -> PCB LEDs
      'M 292 88 L 292 104 L 365 143', // S2/S3 -> Buttons
      'M 417 82 L 417 110 L 391 150', // UART -> 4-pin UART header
      'M 550 98 L 550 112 L 478 149', // SD Card -> MicroSD slot
      'M 665 92 L 665 104 L 552 141', // FAN Socket -> J5/J3
      `M 722 ${rightAnchorYs.jtag} L 605 ${rightAnchorYs.jtag} L 523 220`, // JTAG -> Black 2x7 header
      Math.abs(rightAnchorYs.rtc - 293) <= 2
        ? 'M 722 293 L 482 293'
        : `M 722 ${rightAnchorYs.rtc} L 650 ${rightAnchorYs.rtc} L 620 293 L 482 293`, // RTC DS1307 -> RTC IC
      `M 722 ${rightAnchorYs.pwr} L 664 ${rightAnchorYs.pwr} L 639 356`, // 12V Power -> Molex 6-pin
      'M 138 291 L 339 291', // PL XTAL 50MHz -> N18 pad
      'M 145 436 L 145 426 L 262 376', // DATA3
      'M 430 436 L 430 426 L 396 376', // DATA2
      'M 715 436 L 715 426 L 526 376', // DATA1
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
          {/* Perspective EBAZ4205 PCB cutout (transparent WebP matching 16:9 framing) */}
          <img
            src="/assets/aistudio/ebaz4205-board_fd0f4588.webp"
            alt="EBAZ4205 Zynq-7010 Board"
            referrerPolicy="no-referrer"
            style={{
              position: 'absolute',
              left: 148,
              top: 106,
              width: 564,
              height: 318,
            }}
            className="object-contain drop-shadow-[0_6px_12px_rgba(15,23,42,0.16)] pointer-events-none z-0"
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

          {/* 1. LEFT TOP: Ethernet GMII via EMIO (x: 6..138, y: 6..236) */}
          <div style={{ left: 6, top: 6, width: 132 }} className={`absolute z-20 ${cardClass(ethActive)}`}>
            <div className={cardHeaderClass(ethActive)}>
              <span>Ethernet GMII</span>
              <span className="font-mono text-[7.5px] text-slate-500">EMIO</span>
            </div>
            <div className="px-1 py-[3px] space-y-[1.5px]">
              {EBAZ_ETHERNET_EMIO_PINS.map((ep) => {
                const mapped = activePinMap.get(ep.pin);
                return (
                  <div
                    key={ep.pin}
                    className="flex items-center justify-between gap-1 text-[8px] leading-none"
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
                      className={`w-[26px] h-[12px] rounded-[2px] font-mono text-[7.5px] text-white flex items-center justify-center shrink-0 transition-colors ${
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

          {/* 2. LEFT LOWER: PL XTAL 50MHz (x: 6..138, y: 268..314) */}
          <div style={{ left: 6, top: 268, width: 132 }} className={`absolute z-20 ${cardClass(xtalActive)}`}>
            <div className={cardHeaderClass(xtalActive)}>
              <span>PL Oscillator</span>
              <span className="font-mono text-[7.5px] text-slate-500">CLK</span>
            </div>
            <button
              type="button"
              onClick={() => void togglePin('N18', 'PL_XTAL', 'PL_XTAL_50MHz (Clock)')}
              title="Click to toggle PL_XTAL_50MHz (N18) constraint"
              className="w-full px-1.5 py-1 flex items-center justify-between text-[8.5px] hover:bg-blue-50/60 transition-colors"
            >
              <span className="font-medium text-slate-800">PL XTAL 50MHz</span>
              <span
                className={`px-1 py-[1px] rounded-[2px] font-mono text-[8px] text-white font-semibold ${
                  xtalActive ? 'bg-blue-600' : 'bg-emerald-600'
                }`}
              >
                N18
              </span>
            </button>
          </div>

          {/* 3. TOP MARGIN: LEDS (x: 152..234, y: 40..94) */}
          <div style={{ left: 152, top: 40, width: 82 }} className={`absolute z-20 ${cardClass(ledActive)}`}>
            <div className={cardHeaderClass(ledActive)}>
              <span>LEDS</span>
              <span className="font-mono text-[7.5px] text-slate-500">PL</span>
            </div>
            <div className="p-1 space-y-[3px]">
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
                    className={`w-full h-[14px] rounded-[2px] font-mono text-[8px] text-white flex items-center justify-between px-1.5 transition-all ${
                      isRed ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    } ${mapped ? 'ring-2 ring-blue-600 font-bold' : ''}`}
                  >
                    <span className="text-[7px] opacity-90">{led.color}</span>
                    <span>{led.pin}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. TOP MARGIN: S2 & S3 Buttons (x: 244..340, y: 42..88) */}
          <div style={{ left: 244, top: 42, width: 96 }} className={`absolute z-20 ${cardClass(btnActive)}`}>
            <div className={cardHeaderClass(btnActive)}>
              <span>Buttons</span>
              <span className="font-mono text-[7.5px] text-slate-500">MIO</span>
            </div>
            <div className="p-1 grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => void togglePin('MIO20', 'SD', 'BTN_S2')}
                className={`py-[3px] rounded-[2px] font-mono text-[7.5px] border transition-colors ${
                  activePinMap.has('MIO20')
                    ? 'bg-blue-600 text-white border-blue-700 font-bold'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                S2·M20
              </button>
              <button
                type="button"
                onClick={() => void togglePin('MIO32', 'SD', 'BTN_S3')}
                className={`py-[3px] rounded-[2px] font-mono text-[7.5px] border transition-colors ${
                  activePinMap.has('MIO32')
                    ? 'bg-blue-600 text-white border-blue-700 font-bold'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                S3·M32
              </button>
            </div>
          </div>

          {/* 5. TOP MARGIN: UART Console J7 (x: 350..484, y: 38..82) */}
          <div style={{ left: 350, top: 38, width: 134 }} className={`absolute z-20 ${cardClass(false)}`}>
            <div className={cardHeaderClass(false)}>
              <span>UART Console (J7)</span>
              <span className="font-mono text-[7.5px] text-slate-500">PS</span>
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

          {/* 6. TOP MARGIN: SD Card Socket (x: 494..606, y: 4..98) */}
          <div style={{ left: 494, top: 4, width: 112 }} className={`absolute z-20 ${cardClass(sdActive)}`}>
            <div className={cardHeaderClass(sdActive)}>
              <span>SD Card</span>
              <span className="font-mono text-[7.5px] text-slate-500">SDIO0</span>
            </div>
            <div className="px-1 py-[2px] space-y-[1px]">
              {EBAZ_SD_CARD_PINS.map((sd) => {
                const mapped = activePinMap.get(sd.pin);
                return (
                  <button
                    key={sd.pin}
                    type="button"
                    onClick={() => void togglePin(sd.pin, 'SD', `SD_${sd.signal}`)}
                    className={`w-full flex justify-between gap-1 text-[7.5px] leading-[1.15] px-1 rounded-[2px] hover:bg-blue-50 ${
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

          {/* 7. TOP MARGIN: FAN Socket J5/J3 (x: 616..714, y: 28..92) */}
          <div style={{ left: 616, top: 28, width: 98 }} className={`absolute z-20 ${cardClass(fanActive)}`}>
            <div className={cardHeaderClass(fanActive)}>
              <span>FAN Socket</span>
              <span className="font-mono text-[7.5px] text-slate-500">J5/J3</span>
            </div>
            <div className="p-1 space-y-[2px] text-[7.5px]">
              <div className="grid grid-cols-3 text-center font-semibold text-slate-600 leading-none">
                <span />
                <span>J5</span>
                <span>J3</span>
              </div>
              <div className="grid grid-cols-3 items-center gap-0.5">
                <span className="text-slate-600 text-[7px]">SPD</span>
                {EBAZ_FAN_PINS.slice(0, 2).map((fp) => {
                  const mapped = activePinMap.get(fp.pin);
                  return (
                    <button
                      key={fp.pin}
                      type="button"
                      onClick={() => void togglePin(fp.pin, 'DATA3', `FAN_${fp.signal}`)}
                      className={`h-[13px] rounded-[2px] font-mono text-[7.5px] text-white flex items-center justify-center ${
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
              <div className="grid grid-cols-3 items-center gap-0.5">
                <span className="text-slate-600 text-[7px]">PWM</span>
                {EBAZ_FAN_PINS.slice(2, 4).map((fp) => {
                  const mapped = activePinMap.get(fp.pin);
                  return (
                    <button
                      key={fp.pin}
                      type="button"
                      onClick={() => void togglePin(fp.pin, 'DATA3', `FAN_${fp.signal}`)}
                      className={`h-[13px] rounded-[2px] font-mono text-[7.5px] text-white flex items-center justify-center ${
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

          {/* 8–10. RIGHT COLUMN: Stacked via flex so JTAG, RTC DS1307, and 12V Power never overlap */}
          <div
            ref={markerSuffix === 'inline' ? inlineRightColRef : undefined}
            style={{ left: 722, top: RIGHT_COL_TOP, width: 132 }}
            className="absolute z-20 flex flex-col gap-[14px]"
          >
            {/* 8. JTAG 2x7 Header */}
            <div className={cardClass(false)}>
              <div className={cardHeaderClass(false)}>
                <span>JTAG Debug</span>
                <span className="font-mono text-[7.5px] text-slate-500">2×7</span>
              </div>
              <div className="p-1 space-y-[2px] text-[8px]">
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

            {/* 9. RTC DS1307 */}
            <div className={cardClass(false)}>
              <div className={cardHeaderClass(false)}>
                <span>RTC DS1307</span>
                <span className="font-mono text-[7.5px] text-slate-500">I2C0</span>
              </div>
              <div className="p-1 space-y-[2px] text-[8px] font-mono leading-none">
                <div className="flex justify-between items-center px-1.5 py-[3px] rounded-[2px] bg-slate-50 border border-slate-200">
                  <span className="text-blue-700 font-semibold">SCL</span>
                  <span className="text-slate-800">MIO26</span>
                </div>
                <div className="flex justify-between items-center px-1.5 py-[3px] rounded-[2px] bg-slate-50 border border-slate-200">
                  <span className="text-blue-700 font-semibold">SDA</span>
                  <span className="text-slate-800">MIO27</span>
                </div>
              </div>
            </div>

            {/* 10. 12V Power Molex 6-Pin */}
            <div className={cardClass(false)}>
              <div className={cardHeaderClass(false)}>
                <span>12V Power (Molex)</span>
                <span className="font-mono text-[7.5px] text-slate-500">2×3</span>
              </div>
              <div className="p-1 grid grid-cols-3 gap-0.5 text-[7.5px] font-mono leading-none text-center">
                <div className="rounded-[2px] bg-slate-600 text-white py-[4px]">GND</div>
                <div className="rounded-[2px] bg-slate-600 text-white py-[4px]">GND</div>
                <div className="rounded-[2px] bg-slate-600 text-white py-[4px]">GND</div>
                <div className="rounded-[2px] bg-red-600 text-white py-[4px] font-semibold">+12V</div>
                <div className="rounded-[2px] bg-red-600 text-white py-[4px] font-semibold">+12V</div>
                <div className="rounded-[2px] bg-red-600 text-white py-[4px] font-semibold">+12V</div>
              </div>
            </div>
          </div>

          {/* 11. BOTTOM ROW: DATA3, DATA2, DATA1 Interactive Header Overlays (x: 6..854, y: 436..518) */}
          <div
            style={{ left: 6, right: 6, top: 436 }}
            className="absolute grid grid-cols-3 gap-2 z-20"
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

                  <div className="px-1 py-1 space-y-[2px]">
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
                              className={`h-[15px] text-[7px] font-mono leading-none flex items-center justify-center rounded-[2px] transition-colors ${bgClass}`}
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

  const fitScale = Math.max(0.45, (containerWidth - 10) / STAGE_W);
  const effectiveScale = fitScale * zoomFactor;

  return (
    <div className="p-2 space-y-2 text-[12px] bg-white">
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
        className="border border-slate-200 rounded-md bg-[#F8F9FB] overflow-auto p-1 cursor-grab active:cursor-grabbing"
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
                <Option value="LVCMOS33">LVCMOS33 (Bank 34/35 3.3V)</Option>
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
              {renderScaledOverlayStage(1.12 * modalZoomFactor, 'modal')}
            </DialogContent>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
