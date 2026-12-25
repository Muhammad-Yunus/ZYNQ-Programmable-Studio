import { useMemo, useState } from 'react';
import { Input } from '@fluentui/react-components';
import {
  ChevronDown16Regular,
  ChevronRight16Regular,
  PanelLeftContract16Regular,
  PanelLeftExpand16Regular,
  Search16Regular,
} from '@fluentui/react-icons';
import {
  BLOCK_LIBRARY,
  LIBRARY_GROUPS,
  type BlockLibraryItem,
  type LibraryGroup,
} from '../shared/blockTemplates';
import type { NodeDomain } from '../shared/types';

interface BlockLibraryDrawerProps {
  onAddBlock: (item: BlockLibraryItem) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

function LibraryGlyph({ iconKey }: { iconKey: BlockLibraryItem['iconKey'] }) {
  const cls = 'w-4 h-4 text-slate-600 shrink-0';
  switch (iconKey) {
    case 'clock':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M2 13h3V7h4v6h4V7h5" strokeLinecap="square" />
        </svg>
      );
    case 'sine':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M2 10c2-6 4-6 6 0s4 6 6 0 4-6 4-6" strokeLinecap="round" />
        </svg>
      );
    case 'fir':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 15V5h6l5 10h3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'fft':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 15V4M3 15h14M6 15v-5M9 15V6M12 15v-8M15 15v-3" strokeLinecap="round" />
        </svg>
      );
    case 'fifo':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 5h12M4 15h12M7 5v10M10 5v10M13 5v10" strokeLinecap="round" />
        </svg>
      );
    case 'dma':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="5" width="7" height="10" rx="1" />
          <path d="M13 10h4M15 7l2 3-2 3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'adc':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M15 5H7l-4 5 4 5h8V5z" strokeLinejoin="round" />
        </svg>
      );
    case 'audio':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 10v0M7 7v6M10 4v12M13 7v6M16 9v2" strokeLinecap="round" />
        </svg>
      );
    case 'video':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="5" width="14" height="10" rx="1.5" />
          <path d="M8 8l5 2-5 2V8z" />
        </svg>
      );
    case 'eth':
    case 'telemetry':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="5" cy="10" r="2" />
          <circle cx="14" cy="5" r="2" />
          <circle cx="14" cy="15" r="2" />
          <path d="M7 9l5-3M7 11l5 3" />
        </svg>
      );
    case 'sdr':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M5 16V7M3 6a4 4 0 0 1 4 0M9 12c1.5-4 3-4 4.5 0s3 4 4.5 0" strokeLinecap="round" />
        </svg>
      );
    case 'bus':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M4 6h12M4 10h12M4 14h12" strokeLinecap="round" />
          <circle cx="7" cy="6" r="1" fill="currentColor" />
          <circle cx="13" cy="10" r="1" fill="currentColor" />
          <circle cx="9" cy="14" r="1" fill="currentColor" />
        </svg>
      );
    case 'math':
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M5 4l11 6-11 6V4z" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" className={cls} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="5" y="5" width="10" height="10" rx="1.5" />
          <path d="M8 2v3M12 2v3M8 15v3M12 15v3M2 8h3M2 12h3M15 8h3M15 12h3" strokeLinecap="round" />
        </svg>
      );
  }
}

export default function BlockLibraryDrawer({
  onAddBlock,
  collapsed,
  onToggleCollapse,
}: BlockLibraryDrawerProps) {
  const [search, setSearch] = useState('');
  const [domainFilter, setDomainFilter] = useState<'all' | NodeDomain>('all');
  const [openGroups, setOpenGroups] = useState<Record<LibraryGroup, boolean>>({
    'Clock & Reset': true,
    'ADC / DAC & Capture': true,
    'DSP & Math': true,
    'SDR & RF': true,
    'Audio & I2S': false,
    'Video & HDMI': false,
    'Ethernet & Telemetry': false,
    'Peripherals (I2C/SPI/GPIO/PWM)': true,
    'DMA, Memory & Custom IP': true,
  });

  const plTotal = useMemo(() => BLOCK_LIBRARY.filter((b) => b.domain === 'pl').length, []);
  const psTotal = useMemo(() => BLOCK_LIBRARY.filter((b) => b.domain === 'ps').length, []);

  const groupedBlocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return LIBRARY_GROUPS.map((group) => {
      const items = BLOCK_LIBRARY.filter((b) => {
        if (b.group !== group) return false;
        if (domainFilter !== 'all' && b.domain !== domainFilter) return false;
        if (!q) return true;
        return (
          b.title.toLowerCase().includes(q) ||
          b.type.toLowerCase().includes(q) ||
          b.defaultSubtitle.toLowerCase().includes(q) ||
          b.vlnv.toLowerCase().includes(q)
        );
      });
      return { group, items };
    }).filter((g) => g.items.length > 0);
  }, [search, domainFilter]);

  if (collapsed) {
    return (
      <button
        type="button"
        title="Expand IP Catalog"
        aria-label="Expand IP Catalog"
        onClick={onToggleCollapse}
        className="group w-8 h-full bg-white border-r border-slate-200 flex flex-col items-center py-2.5 gap-2.5 hover:bg-[#FAF5D4]/60 transition-colors cursor-pointer shrink-0"
      >
        <span className="w-6 h-6 rounded flex items-center justify-center text-slate-500 group-hover:text-[#353004] group-hover:bg-[#F6EEB8] transition-colors shrink-0">
          <PanelLeftExpand16Regular />
        </span>
        <span className="w-4 h-px bg-slate-200 group-hover:bg-[#CFB904]/60 transition-colors shrink-0" />
        <span className="[writing-mode:vertical-rl] rotate-180 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-600 group-hover:text-[#353004] select-none whitespace-nowrap">
          <span>IP Catalog</span>
          <span className="text-[10px] font-mono font-medium text-slate-400 group-hover:text-[#494107] tabular-nums">
            ({BLOCK_LIBRARY.length})
          </span>
        </span>
      </button>
    );
  }

  return (
    <aside className="w-[238px] flex flex-col bg-white h-full overflow-hidden">
      <div className="px-3 pt-2.5 pb-2 flex items-center justify-between border-b border-slate-100">
        <div className="flex items-center gap-1.5">
          <span className="text-[13px] font-semibold text-slate-900">IP Catalog</span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            ({BLOCK_LIBRARY.length})
          </span>
        </div>
        <button
          type="button"
          title="Collapse IP Catalog"
          aria-label="Collapse IP Catalog"
          onClick={onToggleCollapse}
          className="w-6 h-6 rounded flex items-center justify-center text-slate-500 hover:text-[#353004] hover:bg-[#FAF5D4] transition-colors"
        >
          <PanelLeftContract16Regular />
        </button>
      </div>

      <div className="px-2.5 py-2 border-b border-slate-100 space-y-2">
        <Input
          size="small"
          contentBefore={<Search16Regular className="text-slate-400" />}
          placeholder="Search 57 PL/PS blocks..."
          value={search}
          onChange={(_, d) => setSearch(d.value)}
          style={{ width: '100%', fontSize: 12 }}
        />

        {/* Domain Filter (All vs PL Bitstream vs PS FreeRTOS) */}
        <div className="grid grid-cols-3 gap-1 bg-slate-100 p-0.5 rounded border border-slate-200">
          <button
            type="button"
            onClick={() => setDomainFilter('all')}
            className={`py-0.5 rounded-xs text-[10.5px] font-medium tabular-nums transition-colors ${
              domainFilter === 'all'
                ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All ({BLOCK_LIBRARY.length})
          </button>
          <button
            type="button"
            onClick={() => setDomainFilter('pl')}
            title="Bitstream-dependent IP implemented in PL FPGA fabric"
            className={`py-0.5 rounded-xs text-[10.5px] font-medium tabular-nums transition-colors ${
              domainFilter === 'pl'
                ? 'bg-amber-50 text-amber-900 font-semibold border border-amber-300'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PL ({plTotal})
          </button>
          <button
            type="button"
            onClick={() => setDomainFilter('ps')}
            title="Software tasks running purely in ARM Cortex-A9 PS FreeRTOS"
            className={`py-0.5 rounded-xs text-[10.5px] font-medium tabular-nums transition-colors ${
              domainFilter === 'ps'
                ? 'bg-slate-900 text-white font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PS ({psTotal})
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-2.5">
        {groupedBlocks.map(({ group, items }) => {
          const isOpen = search.trim() || domainFilter !== 'all' ? true : openGroups[group];
          return (
            <div key={group}>
              <button
                type="button"
                onClick={() =>
                  setOpenGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                }
                className="w-full flex items-center justify-between py-1 text-[11.5px] font-semibold text-slate-800 hover:text-slate-950"
              >
                <span className="flex items-center gap-1 truncate">
                  {isOpen ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                  <span className="truncate">{group}</span>
                </span>
                <span className="text-[10.5px] font-mono text-slate-400 tabular-nums shrink-0">
                  {items.length}
                </span>
              </button>

              {isOpen && (
                <div className="mt-1 space-y-1">
                  {items.map((item) => (
                    <div
                      key={item.type}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/zynqflow-block', item.type);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => onAddBlock(item)}
                      title={`${item.title} (${
                        item.domain === 'pl'
                          ? 'PL Block: Verilog RTL / Vivado IP + PS Vitis C Driver'
                          : 'PS Block: ARM Cortex-A9 FreeRTOS C Task'
                      }) — ${item.vlnv}`}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 bg-white border border-slate-200 rounded-md text-[11.5px] font-medium text-slate-800 cursor-grab active:cursor-grabbing hover:border-[#CFB904] hover:bg-[#FAF5D4] transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <LibraryGlyph iconKey={item.iconKey} />
                        <div className="min-w-0">
                          <div className="truncate">{item.title}</div>
                          <div className="text-[9.5px] font-mono text-slate-400 truncate">
                            {item.domain === 'pl' ? 'HDL/RTL + Vitis C Drv' : 'PS FreeRTOS Task'}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 px-1 py-[1px] rounded-xs text-[9px] font-mono font-bold leading-none border ${
                          item.domain === 'pl'
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : 'bg-slate-900 text-white border-slate-900'
                        }`}
                      >
                        {item.domain.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {groupedBlocks.length === 0 && (
          <div className="py-8 text-center text-[11.5px] text-slate-500">
            No matching IP blocks.
          </div>
        )}
      </div>
    </aside>
  );
}
