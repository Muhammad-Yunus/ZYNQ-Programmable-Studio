import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownload16Regular,
  Delete16Regular,
  PlugConnected20Regular,
  PlugDisconnected20Regular,
  Send16Regular,
} from '@fluentui/react-icons';

interface WebSerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

interface WebSerialPort {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open: (options: {
    baudRate: number;
    dataBits?: 7 | 8;
    stopBits?: 1 | 2;
    parity?: 'none' | 'even' | 'odd';
    flowControl?: 'none' | 'hardware';
  }) => Promise<void>;
  close: () => Promise<void>;
  setSignals: (signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
  }) => Promise<void>;
  getInfo: () => WebSerialPortInfo;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
}

interface WebSerialNavigator {
  serial?: {
    requestPort: () => Promise<WebSerialPort>;
    getPorts: () => Promise<WebSerialPort[]>;
  };
}

interface SerialLogEntry {
  id: number;
  ts: string;
  dir: 'rx' | 'tx' | 'sys';
  text: string;
  hex: string;
}

interface SerialClientViewProps {
  configuredPortHint: string;
  onConnectionChange?: (connected: boolean, label: string) => void;
  onSamplesReceived?: (samples: number[]) => void;
  onRxBytesChange?: (totalBytes: number) => void;
}

const BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

/**
 * Extract real numeric ADC/DSP sample values from a single UART line.
 * Supports formats such as:
 *   - "2048" or "-12.5"
 *   - "2048,2051,2040,..." (CSV)
 *   - "ADC:2048" / "SAMPLE=1950" / "CH0:2048"
 *   - JSON: {"samples":[2048,1950,...]} or {"value":2048}
 */
function parseSamplesFromLine(rawLine: string): number[] {
  const line = rawLine.trim();
  if (!line) return [];

  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (Array.isArray(obj.samples)) {
        return obj.samples.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      }
      if (typeof obj.value === 'number' && Number.isFinite(obj.value)) {
        return [obj.value];
      }
      if (typeof obj.adc === 'number' && Number.isFinite(obj.adc)) {
        return [obj.adc];
      }
    } catch {
      return [];
    }
  }

  // Strip common single-channel prefix like "ADC:" / "CH0=" / "RAW:"
  const stripped = line.replace(/^[A-Za-z][A-Za-z0-9_]*\s*[:=]\s*/, '');
  const tokens = stripped.split(/[,\s;]+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const nums: number[] = [];
  for (const tok of tokens) {
    if (!/^[+-]?\d+(\.\d+)?$/.test(tok)) {
      return [];
    }
    const n = Number(tok);
    if (!Number.isFinite(n)) return [];
    nums.push(n);
  }
  return nums;
}

function formatHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

function nowStamp(): string {
  const d = new Date();
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${d.toLocaleTimeString('en-GB', { hour12: false })}.${ms}`;
}

export default function SerialClientView({
  configuredPortHint,
  onConnectionChange,
  onSamplesReceived,
  onRxBytesChange,
}: SerialClientViewProps) {
  const webSerial = (navigator as unknown as WebSerialNavigator).serial;
  const serialSupported = Boolean(webSerial);

  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [portLabel, setPortLabel] = useState<string>('');
  const [baudRate, setBaudRate] = useState<number>(115200);
  const [lineEnding, setLineEnding] = useState<'lf' | 'crlf' | 'cr' | 'none'>('crlf');
  const [hexView, setHexView] = useState(false);
  const [hexTx, setHexTx] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [dtr, setDtr] = useState(false);
  const [rts, setRts] = useState(false);
  const [txInput, setTxInput] = useState('');
  const [rxBytes, setRxBytes] = useState(0);
  const [txBytes, setTxBytes] = useState(0);
  const [entries, setEntries] = useState<SerialLogEntry[]>([]);

  const portRef = useRef<WebSerialPort | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const keepReadingRef = useRef(false);
  const entryIdRef = useRef(1);
  const rxLineBufRef = useRef('');
  const rxHexBufRef = useRef<number[]>([]);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef(-1);

  const pushEntry = useCallback((dir: SerialLogEntry['dir'], text: string, hex = '') => {
    const id = entryIdRef.current++;
    const ts = nowStamp();
    setEntries((prev) => {
      const next = [...prev, { id, ts, dir, text, hex }];
      return next.length > 800 ? next.slice(next.length - 800) : next;
    });
  }, []);

  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [autoScroll, entries]);

  const disconnectPort = useCallback(
    async (reason?: string) => {
      keepReadingRef.current = false;
      try {
        if (readerRef.current) {
          await readerRef.current.cancel().catch(() => {});
          readerRef.current.releaseLock();
          readerRef.current = null;
        }
      } catch {
        // ignore reader cleanup error
      }
      try {
        if (portRef.current) {
          await portRef.current.close().catch(() => {});
          portRef.current = null;
        }
      } catch {
        // ignore port close error
      }
      rxLineBufRef.current = '';
      rxHexBufRef.current = [];
      setConnected(false);
      setPortLabel('');
      onConnectionChange?.(false, '');
      if (reason) {
        pushEntry('sys', reason);
      }
    },
    [onConnectionChange, pushEntry]
  );

  useEffect(() => {
    return () => {
      void disconnectPort();
    };
  }, [disconnectPort]);

  const startReadLoop = useCallback(
    async (port: WebSerialPort) => {
      const decoder = new TextDecoder('utf-8', { fatal: false });
      keepReadingRef.current = true;

      while (port.readable && keepReadingRef.current) {
        const reader = port.readable.getReader();
        readerRef.current = reader;
        try {
          while (keepReadingRef.current) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;

            setRxBytes((c) => {
              const next = c + value.length;
              onRxBytesChange?.(next);
              return next;
            });
            const textChunk = decoder.decode(value, { stream: true });
            rxLineBufRef.current += textChunk;
            for (let i = 0; i < value.length; i++) {
              rxHexBufRef.current.push(value[i]);
            }

            // Flush complete lines immediately; if long stream without newline, flush chunk so UI stays live
            const parts = rxLineBufRef.current.split(/\r?\n/);
            if (parts.length > 1) {
              const complete = parts.slice(0, -1);
              rxLineBufRef.current = parts[parts.length - 1];
              const hexStr = formatHex(new Uint8Array(rxHexBufRef.current));
              rxHexBufRef.current = [];
              const parsedBatch: number[] = [];
              complete.forEach((line, idx) => {
                pushEntry('rx', line, idx === 0 ? hexStr : '');
                if (onSamplesReceived) {
                  const vals = parseSamplesFromLine(line);
                  if (vals.length > 0) parsedBatch.push(...vals);
                }
              });
              if (parsedBatch.length > 0 && onSamplesReceived) {
                onSamplesReceived(parsedBatch);
              }
            } else if (rxLineBufRef.current.length >= 120 || rxHexBufRef.current.length >= 32) {
              const partial = rxLineBufRef.current;
              const hexStr = formatHex(new Uint8Array(rxHexBufRef.current));
              rxLineBufRef.current = '';
              rxHexBufRef.current = [];
              pushEntry('rx', partial, hexStr);
            }
          }
        } catch (err) {
          if (keepReadingRef.current) {
            pushEntry('sys', `[Serial Read Error] ${(err as Error).message}`);
          }
          break;
        } finally {
          try {
            reader.releaseLock();
          } catch {
            // ignore
          }
          readerRef.current = null;
        }
      }
    },
    [onRxBytesChange, onSamplesReceived, pushEntry]
  );

  const handleConnect = async () => {
    if (!webSerial) {
      pushEntry(
        'sys',
        'Web Serial API is not supported in this browser. Open ZYNQ Programmable Studio in Chrome or Edge on localhost / HTTPS.'
      );
      return;
    }

    setConnecting(true);
    try {
      const port = await webSerial.requestPort();
      await port.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none',
      });

      const info = port.getInfo();
      const vid = info.usbVendorId ? info.usbVendorId.toString(16).padStart(4, '0').toUpperCase() : null;
      const pid = info.usbProductId ? info.usbProductId.toString(16).padStart(4, '0').toUpperCase() : null;
      const label = vid && pid ? `USB ${vid}:${pid} @ ${baudRate} 8N1` : `Serial Port @ ${baudRate} 8N1`;

      const onHwDisconnect = () => {
        void disconnectPort('[USB Serial device disconnected]');
      };
      port.addEventListener('disconnect', onHwDisconnect);

      portRef.current = port;
      setPortLabel(label);
      setConnected(true);
      onConnectionChange?.(true, label);
      pushEntry('sys', `[Connected] ${label}`);

      void startReadLoop(port);
    } catch (err) {
      const msg = (err as Error).message || 'Failed to open serial port';
      if (!/No port selected/i.test(msg)) {
        pushEntry('sys', `[Connect Error] ${msg}`);
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleToggleSignal = async (kind: 'dtr' | 'rts') => {
    const nextDtr = kind === 'dtr' ? !dtr : dtr;
    const nextRts = kind === 'rts' ? !rts : rts;
    setDtr(nextDtr);
    setRts(nextRts);
    if (portRef.current && connected) {
      try {
        await portRef.current.setSignals({
          dataTerminalReady: nextDtr,
          requestToSend: nextRts,
        });
      } catch (err) {
        pushEntry('sys', `[Signal Error] ${(err as Error).message}`);
      }
    }
  };

  const handleSend = async () => {
    if (!portRef.current?.writable || !connected) {
      pushEntry('sys', '[Not Connected] Connect to a USB-UART port first.');
      return;
    }

    let payloadBytes: Uint8Array;
    let displayText = txInput;

    if (hexTx) {
      const cleaned = txInput.replace(/[^0-9a-fA-F]/g, '');
      if (cleaned.length === 0 || cleaned.length % 2 !== 0) {
        pushEntry('sys', '[HEX TX Error] Enter even-length hex bytes (e.g. AA 55 01).');
        return;
      }
      const arr = new Uint8Array(cleaned.length / 2);
      for (let i = 0; i < arr.length; i++) {
        arr[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
      }
      payloadBytes = arr;
      displayText = formatHex(arr);
    } else {
      const suffix =
        lineEnding === 'crlf'
          ? '\r\n'
          : lineEnding === 'lf'
          ? '\n'
          : lineEnding === 'cr'
          ? '\r'
          : '';
      payloadBytes = new TextEncoder().encode(txInput + suffix);
    }

    const writer = portRef.current.writable.getWriter();
    try {
      await writer.write(payloadBytes);
      setTxBytes((c) => c + payloadBytes.length);
      pushEntry('tx', displayText || '(newline)', formatHex(payloadBytes));
      if (txInput.trim()) {
        historyRef.current = [txInput, ...historyRef.current.slice(0, 49)];
        historyIdxRef.current = -1;
      }
      setTxInput('');
    } catch (err) {
      pushEntry('sys', `[TX Error] ${(err as Error).message}`);
    } finally {
      writer.releaseLock();
    }
  };

  const handleSaveLog = () => {
    const content = entries
      .map((e) => `[${e.ts}] [${e.dir.toUpperCase()}] ${hexView && e.hex ? e.hex : e.text}`)
      .join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zynq-serial-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="h-full flex flex-col bg-white">
      {/* Serial Controls Toolbar */}
      <div className="px-3 py-1.5 border-b border-slate-200 bg-[#F8F9FB] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          {!connected ? (
            <button
              type="button"
              disabled={!serialSupported || connecting}
              onClick={() => void handleConnect()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#CFB904] text-[#1F1B06] hover:bg-[#BFA904] disabled:opacity-50"
              title={
                serialSupported
                  ? 'Select USB-UART serial port (FTDI / CP2102 / CH340 -> EBAZ4205 UART1)'
                  : 'Requires Chrome/Edge Web Serial API'
              }
            >
              <PlugConnected20Regular className="w-3.5 h-3.5" />
              <span>{connecting ? 'Opening...' : 'Connect Serial'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void disconnectPort('[Disconnected]')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-red-600 text-white hover:bg-red-700"
            >
              <PlugDisconnected20Regular className="w-3.5 h-3.5" />
              <span>Disconnect</span>
            </button>
          )}

          <select
            aria-label="Baud Rate"
            disabled={connected}
            value={baudRate}
            onChange={(e) => setBaudRate(Number(e.target.value))}
            className="px-2 py-0.5 rounded border border-slate-200 bg-white text-[11px] font-mono text-slate-800 disabled:bg-slate-100"
          >
            {BAUD_RATES.map((b) => (
              <option key={b} value={b}>
                {b} baud
              </option>
            ))}
          </select>

          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600">
            {connected ? portLabel : `8N1 • Target hint: ${configuredPortHint}`}
          </span>

          <button
            type="button"
            disabled={!connected}
            onClick={() => void handleToggleSignal('dtr')}
            className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono border disabled:opacity-45 ${
              dtr
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
            title="Toggle Data Terminal Ready (DTR)"
          >
            DTR
          </button>
          <button
            type="button"
            disabled={!connected}
            onClick={() => void handleToggleSignal('rts')}
            className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono border disabled:opacity-45 ${
              rts
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
            title="Toggle Request To Send (RTS)"
          >
            RTS
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10.5px] font-mono text-slate-500 tabular-nums mr-1">
            RX {rxBytes}B · TX {txBytes}B
          </span>
          <button
            type="button"
            onClick={() => setHexView((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10.5px] font-mono border ${
              hexView
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
          >
            HEX
          </button>
          <button
            type="button"
            onClick={() => setShowTimestamps((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10.5px] font-mono border ${
              showTimestamps
                ? 'bg-[#F6EEB8] text-[#353004] border-[#CFB904]'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
          >
            Time
          </button>
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10.5px] font-mono border ${
              autoScroll
                ? 'bg-[#F6EEB8] text-[#353004] border-[#CFB904]'
                : 'bg-white text-slate-600 border-slate-200'
            }`}
          >
            Scroll
          </button>
          <button
            type="button"
            onClick={handleSaveLog}
            disabled={entries.length === 0}
            title="Save Serial Log"
            className="p-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 disabled:opacity-40"
          >
            <ArrowDownload16Regular className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setEntries([]);
              setRxBytes(0);
              setTxBytes(0);
            }}
            title="Clear Serial Console"
            className="p-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-red-600"
          >
            <Delete16Regular className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* RX/TX Log Viewport */}
      <div
        ref={logContainerRef}
        className="flex-1 overflow-auto p-2.5 font-mono text-[11.5px] leading-[1.5] bg-white space-y-0.5"
      >
        {!serialSupported ? (
          <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 text-[11px]">
            Browser Anda tidak mendukung Web Serial API (<code>navigator.serial</code>). Gunakan{' '}
            <strong>Google Chrome</strong> atau <strong>Microsoft Edge</strong> pada{' '}
            <code>http://localhost:3000</code> atau HTTPS untuk terhubung ke USB-UART EBAZ4205.
          </div>
        ) : entries.length === 0 ? (
          <div className="text-slate-500 text-[11.5px]">
            Ready. Click <strong>Connect Serial</strong> to open a USB-UART port (EBAZ4205{' '}
            <code>ps7_uart_1</code> default: <strong>115200 8N1</strong> on MIO 24/25).
          </div>
        ) : (
          entries.map((e) => (
            <div
              key={e.id}
              className={
                e.dir === 'tx'
                  ? 'text-[#645905]'
                  : e.dir === 'sys'
                  ? 'text-slate-500 italic'
                  : 'text-slate-900'
              }
            >
              {showTimestamps && <span className="text-slate-400 mr-2">[{e.ts}]</span>}
              {e.dir === 'tx' && <span className="font-semibold mr-1">&gt;</span>}
              <span>{hexView && e.hex ? e.hex : e.text}</span>
            </div>
          ))
        )}
      </div>

      {/* TX Command Bar */}
      <div className="px-2.5 py-1.5 border-t border-slate-200 bg-[#F8F9FB] flex items-center gap-2 shrink-0">
        <input
          type="text"
          value={txInput}
          onChange={(e) => setTxInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleSend();
            } else if (e.key === 'ArrowUp' && historyRef.current.length > 0) {
              e.preventDefault();
              const nextIdx = Math.min(historyRef.current.length - 1, historyIdxRef.current + 1);
              historyIdxRef.current = nextIdx;
              setTxInput(historyRef.current[nextIdx]);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              const nextIdx = historyIdxRef.current - 1;
              historyIdxRef.current = nextIdx;
              setTxInput(nextIdx >= 0 ? historyRef.current[nextIdx] : '');
            }
          }}
          placeholder={
            hexTx
              ? 'Send HEX bytes (e.g. AA 55 01)...'
              : connected
              ? 'Type UART command and press Enter...'
              : 'Connect Serial port above to send UART data...'
          }
          className="flex-1 px-2.5 py-1 rounded border border-slate-200 bg-white font-mono text-[11.5px] text-slate-900 focus:outline-none focus:border-[#CFB904]"
        />
        <label className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={hexTx}
            onChange={(e) => setHexTx(e.target.checked)}
            className="accent-blue-600"
          />
          <span>HEX</span>
        </label>
        {!hexTx && (
          <select
            aria-label="Line Ending"
            value={lineEnding}
            onChange={(e) => setLineEnding(e.target.value as 'lf' | 'crlf' | 'cr' | 'none')}
            className="px-1.5 py-1 rounded border border-slate-200 bg-white text-[11px] font-mono text-slate-700"
          >
            <option value="crlf">CR+LF</option>
            <option value="lf">LF</option>
            <option value="cr">CR</option>
            <option value="none">No NL</option>
          </select>
        )}
        <button
          type="button"
          disabled={!connected}
          onClick={() => void handleSend()}
          className="inline-flex items-center gap-1 px-3 py-1 rounded text-[11.5px] font-medium bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-45"
        >
          <Send16Regular className="w-3.5 h-3.5" />
          <span>Send</span>
        </button>
      </div>
    </div>
  );
}
