import { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  ArrowDownload16Regular,
  Checkmark16Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Copy16Regular,
  Document16Regular,
  Folder16Regular,
  FolderOpen16Regular,
  PanelLeft16Regular,
} from '@fluentui/react-icons';
import type { BuildRunRecord, CodegenBundle } from '../shared/types';

export type CodeFileTab =
  | 'c'
  | 'tcl'
  | 'pl_jtag'
  | 'xdc'
  | 'vitis'
  | 'jtag'
  | 'makefile'
  | `rtl:${string}`
  | `drv:${string}`;

interface CodePanelProps {
  projectName: string;
  codegen: CodegenBundle;
  builds?: BuildRunRecord[];
  fullWidth?: boolean;
  requestedTab?: { tab: CodeFileTab; seq: number } | null;
}

function highlightLine(line: string, lang: 'c' | 'tcl' | 'xdc' | 'make' | 'verilog') {
  const trimmed = line.trim();
  if (
    (lang === 'c' && trimmed.startsWith('//')) ||
    (lang !== 'c' && trimmed.startsWith('#'))
  ) {
    return <span className="text-emerald-700/90">{line}</span>;
  }

  if (lang === 'c' && trimmed.startsWith('#')) {
    const parts = line.split(/(\s+)/);
    return (
      <>
        <span className="text-purple-700 font-medium">{parts[0]}</span>
        <span className="text-amber-700">{parts.slice(1).join('')}</span>
      </>
    );
  }

  const tokens = line.split(
    /(\b(?:module|endmodule|input|output|wire|reg|parameter|integer|always|posedge|begin|end|if|else|assign|generate|endgenerate|genvar|for|void|int|while|return|volatile|const|float|uint32_t|int16_t|BaseType_t|TaskHandle_t|create_project|create_bd_design|create_bd_cell|create_bd_port|set_property|get_bd_cells|get_bd_pins|get_bd_intf_pins|get_bd_ports|connect_bd_net|connect_bd_intf_net|assign_bd_address|launch_runs|wait_on_run|write_hw_platform|make_wrapper|create_clock|get_ports|PACKAGE_PIN|IOSTANDARD|platform|domain|app|setws|importsources|open_hw_manager|connect_hw_server|get_hw_targets|open_hw_target|get_hw_devices|current_hw_device|refresh_hw_device|program_hw_devices|close_hw_target|disconnect_hw_server|close_hw_manager|connect|disconnect|targets|rst|fpga|loadhw|dow|con|ps7_init|ps7_post_config)\b|"[^"]*"|0x[0-9a-fA-F]+U?|\d+'[bdh][0-9a-fA-F_]+)/g
  );

  return tokens.map((tok, i) => {
    if (!tok) return null;
    if (tok.startsWith('"') && tok.endsWith('"')) {
      return (
        <span key={i} className="text-amber-700">
          {tok}
        </span>
      );
    }
    if (/^0x[0-9a-fA-F]+U?$/.test(tok)) {
      return (
        <span key={i} className="text-teal-700 font-medium">
          {tok}
        </span>
      );
    }
    if (
      /^(module|endmodule|input|output|wire|reg|parameter|integer|always|posedge|begin|end|assign|generate|endgenerate|genvar|void|int|while|for|if|else|return|volatile|const|create_project|create_bd_design|create_bd_cell|create_bd_port|set_property|connect_bd_net|connect_bd_intf_net|assign_bd_address|launch_runs|wait_on_run|write_hw_platform|make_wrapper|create_clock|platform|domain|app|setws|importsources|open_hw_manager|connect_hw_server|get_hw_targets|open_hw_target|get_hw_devices|current_hw_device|refresh_hw_device|program_hw_devices|close_hw_target|disconnect_hw_server|close_hw_manager|connect|disconnect|targets|rst|fpga|loadhw|dow|con|ps7_init|ps7_post_config)$/.test(
        tok
      )
    ) {
      return (
        <span key={i} className="text-blue-700 font-medium">
          {tok}
        </span>
      );
    }
    if (
      /^(float32_t|uint32_t|BaseType_t|TaskHandle_t|XAxiDma|PACKAGE_PIN|IOSTANDARD|get_bd_cells|get_bd_pins|get_bd_intf_pins|get_ports)$/.test(
        tok
      )
    ) {
      return (
        <span key={i} className="text-indigo-700">
          {tok}
        </span>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}

export default function CodePanel({
  projectName,
  codegen,
  builds = [],
  fullWidth = false,
  requestedTab = null,
}: CodePanelProps) {
  const [activeTab, setActiveTab] = useState<CodeFileTab>(requestedTab?.tab || 'c');
  useEffect(() => {
    if (requestedTab) setActiveTab(requestedTab.tab);
  }, [requestedTab]);
  const [copied, setCopied] = useState(false);
  const [treeOpen, setTreeOpen] = useState(true);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    root: true,
    rtl: true,
    src: true,
    drivers: true,
    vivado_bd: true,
    constraints: true,
    vitis_ws: true,
    build: true,
  });

  const rtlFiles = (codegen.verilogFiles || []).map((vf) => ({
    id: `rtl:${vf.filename}` as CodeFileTab,
    folder: 'rtl' as const,
    filename: vf.filename,
    title: `Verilog RTL Source: rtl/${vf.filename} (Synthesizable Module ${vf.moduleName})`,
    lang: 'verilog' as const,
    content: vf.content,
  }));

  const driverEntries = (codegen.driverFiles || []).flatMap((df) => [
    {
      id: `drv:${df.headerFilename}` as CodeFileTab,
      folder: 'drivers' as const,
      filename: df.headerFilename,
      title: `Vitis C Driver Header: src/drivers/${df.headerFilename} (${df.instanceName})`,
      lang: 'c' as const,
      content: df.headerContent,
    },
    {
      id: `drv:${df.filename}` as CodeFileTab,
      folder: 'drivers' as const,
      filename: df.filename,
      title: `Vitis C Driver Source: src/drivers/${df.filename} (${df.instanceName})`,
      lang: 'c' as const,
      content: df.sourceContent,
    },
  ]);

  const files: Array<{
    id: CodeFileTab;
    folder: 'rtl' | 'src' | 'drivers' | 'vivado_bd' | 'constraints' | 'vitis_ws' | 'root';
    filename: string;
    title: string;
    lang: 'c' | 'tcl' | 'xdc' | 'make' | 'verilog';
    content: string;
  }> = [
    ...rtlFiles,
    {
      id: 'c',
      folder: 'src',
      filename: codegen.cFilename,
      title: `Code Representation: src/${codegen.cFilename} (FreeRTOS C/C++)`,
      lang: 'c',
      content: codegen.cCode,
    },
    ...driverEntries,
    {
      id: 'tcl',
      folder: 'vivado_bd',
      filename: 'design_1.tcl',
      title: 'Vivado Block Design TCL: vivado_bd/design_1.tcl',
      lang: 'tcl',
      content: codegen.vivadoTcl,
    },
    {
      id: 'pl_jtag',
      folder: 'vivado_bd',
      filename: 'program_pl_jtag.tcl',
      title: 'Vivado Hardware Manager JTAG: vivado_bd/program_pl_jtag.tcl',
      lang: 'tcl',
      content: codegen.programPlJtagTcl || '',
    },
    {
      id: 'xdc',
      folder: 'constraints',
      filename: 'ebaz4205.xdc',
      title: 'EBAZ4205 Pin Constraints: constraints/ebaz4205.xdc',
      lang: 'xdc',
      content: codegen.xdc,
    },
    {
      id: 'vitis',
      folder: 'vitis_ws',
      filename: 'vitis_build.tcl',
      title: 'Vitis XSCT Script: vitis_ws/vitis_build.tcl',
      lang: 'tcl',
      content: codegen.vitisTcl,
    },
    {
      id: 'jtag',
      folder: 'vitis_ws',
      filename: 'flash_jtag.tcl',
      title: 'Vitis XSCT JTAG Hardware Deploy: vitis_ws/flash_jtag.tcl',
      lang: 'tcl',
      content: codegen.flashJtagTcl || '',
    },
    {
      id: 'makefile',
      folder: 'root',
      filename: 'Makefile',
      title: 'Cross-Compile Makefile (arm-none-eabi-gcc)',
      lang: 'make',
      content: codegen.makefile,
    },
  ];

  // Extract real generated artifact filenames from successful builds
  const artifactFiles = Array.from(
    new Set(
      builds
        .filter((b) => b.status === 'success' && b.artifactPath)
        .flatMap((b) =>
          String(b.artifactPath)
            .split(',')
            .map((s) => s.trim().replace(/^build\//, ''))
            .filter(Boolean)
        )
    )
  );

  const current = files.find((f) => f.id === activeTab) || files[0];
  const lines = current.content.split('\n');

  const toggleFolder = (key: string) => {
    setExpandedFolders((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(current.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const blob = new Blob([current.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = current.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderFolderBranch = (
    folderKey: 'rtl' | 'src' | 'drivers' | 'vivado_bd' | 'constraints' | 'vitis_ws',
    folderLabel: string
  ) => {
    const isExp = expandedFolders[folderKey];
    const folderFiles = files.filter((f) => f.folder === folderKey);

    return (
      <div key={folderKey} className="space-y-0.5">
        <button
          type="button"
          onClick={() => toggleFolder(folderKey)}
          className="w-full flex items-center gap-1 px-1.5 py-0.5 rounded text-[11.5px] text-slate-700 hover:bg-slate-200/60"
        >
          {isExp ? (
            <ChevronDown16Regular className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight16Regular className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
          {isExp ? (
            <FolderOpen16Regular className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          ) : (
            <Folder16Regular className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          )}
          <span className="truncate font-medium">{folderLabel}</span>
        </button>

        {isExp && (
          <div className="pl-4 space-y-0.5">
            {folderFiles.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setActiveTab(f.id)}
                className={`w-full flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[11.5px] font-mono transition-colors ${
                  current.id === f.id
                    ? 'bg-[#F6EEB8] text-[#353004] font-semibold border border-[#CFB904]'
                    : 'text-slate-700 hover:bg-slate-200/60 border border-transparent'
                }`}
              >
                <Document16Regular className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{f.filename}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full bg-white overflow-hidden">
      {/* Project Workspace Folder Tree (always available inside Code panel) */}
      {treeOpen && (
        <aside
          className={`border-r border-slate-200 bg-[#F8F9FB] flex flex-col shrink-0 overflow-hidden ${
            fullWidth ? 'w-56' : 'w-[164px]'
          }`}
        >
          <div className="px-2.5 py-1.5 border-b border-slate-200 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-600 truncate">
              Workspace Explorer
            </span>
            <button
              type="button"
              title="Hide Workspace Explorer"
              onClick={() => setTreeOpen(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <PanelLeft16Regular className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
            {/* Root Project Folder */}
            <button
              type="button"
              onClick={() => toggleFolder('root')}
              className="w-full flex items-center gap-1 px-1 py-0.5 rounded text-[11.5px] font-semibold text-slate-900 hover:bg-slate-200/60"
            >
              {expandedFolders.root ? (
                <ChevronDown16Regular className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight16Regular className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <FolderOpen16Regular className="w-3.5 h-3.5 text-[#827404] shrink-0" />
              <span className="truncate">{projectName}</span>
            </button>

            {expandedFolders.root && (
              <div className="pl-2 space-y-1">
                {rtlFiles.length > 0 && renderFolderBranch('rtl', `rtl (${rtlFiles.length})`)}
                {renderFolderBranch('src', 'src')}
                {driverEntries.length > 0 && renderFolderBranch('drivers', `src/drivers (${codegen.driverFiles?.length || 0})`)}
                {renderFolderBranch('vivado_bd', 'vivado_bd')}
                {renderFolderBranch('constraints', 'constraints')}
                {renderFolderBranch('vitis_ws', 'vitis_ws')}

                {/* Build Output Folder */}
                <div className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => toggleFolder('build')}
                    className="w-full flex items-center gap-1 px-1.5 py-0.5 rounded text-[11.5px] text-slate-700 hover:bg-slate-200/60"
                  >
                    {expandedFolders.build ? (
                      <ChevronDown16Regular className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight16Regular className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    )}
                    <Folder16Regular className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate font-medium">build</span>
                  </button>
                  {expandedFolders.build && (
                    <div className="pl-5 space-y-0.5">
                      {artifactFiles.length === 0 ? (
                        <div className="text-[10.5px] font-mono text-slate-400 px-1">
                          (no artifacts)
                        </div>
                      ) : (
                        artifactFiles.map((af) => (
                          <div
                            key={af}
                            className="flex items-center gap-1 px-1 py-0.5 text-[11px] font-mono text-emerald-700 truncate"
                            title={`Generated artifact: build/${af}`}
                          >
                            <Document16Regular className="w-3 h-3 shrink-0" />
                            <span className="truncate">{af}</span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Root Makefile */}
                <button
                  type="button"
                  onClick={() => setActiveTab('makefile')}
                  className={`w-full flex items-center gap-1.5 px-2 py-0.5 rounded text-[11.5px] font-mono transition-colors ${
                    activeTab === 'makefile'
                      ? 'bg-[#F6EEB8] text-[#353004] font-semibold border border-[#CFB904]'
                      : 'text-slate-700 hover:bg-slate-200/60 border border-transparent'
                  }`}
                >
                  <Document16Regular className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Makefile</span>
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* VS Code-style active file tab header */}
        <div className="h-9 px-2 border-b border-slate-200 bg-[#F1F5F9] flex items-end justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 min-w-0 h-full pt-1">
            {!treeOpen && (
              <button
                type="button"
                title="Show Workspace Explorer"
                onClick={() => setTreeOpen(true)}
                className="p-1 mb-0.5 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 shrink-0"
              >
                <PanelLeft16Regular className="w-3.5 h-3.5" />
              </button>
            )}
            <div
              title={current.title}
              className="inline-flex items-center gap-1.5 h-full px-3 bg-white border border-slate-200 border-t-2 border-t-[#CFB904] border-b-white -mb-[1px] rounded-t text-[11.5px] font-mono font-semibold text-slate-900 min-w-0"
            >
              <Document16Regular className="w-3.5 h-3.5 text-[#827404] shrink-0" />
              <span className="truncate">{current.filename}</span>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0 pb-1">
            <Button
              size="small"
              appearance="subtle"
              icon={copied ? <Checkmark16Regular /> : <Copy16Regular />}
              onClick={() => void handleCopy()}
              title="Copy code"
            />
            <Button
              size="small"
              appearance="subtle"
              icon={<ArrowDownload16Regular />}
              onClick={handleDownload}
              title={`Download ${current.filename}`}
            />
          </div>
        </div>

        {/* Compact VS Code-style breadcrumb path */}
        <div
          title={current.title}
          className="px-3 py-1 border-b border-slate-100 bg-white flex items-center gap-1 text-[11px] font-mono text-slate-500 shrink-0 overflow-hidden whitespace-nowrap"
        >
          <span className="truncate">{projectName}</span>
          {current.folder !== 'root' && (
            <>
              <ChevronRight16Regular className="w-3 h-3 text-slate-400 shrink-0" />
              <span className="truncate">
                {current.folder === 'drivers' ? 'src/drivers' : current.folder}
              </span>
            </>
          )}
          <ChevronRight16Regular className="w-3 h-3 text-slate-400 shrink-0" />
          <span className="text-slate-800 font-medium truncate">{current.filename}</span>
        </div>

        {/* Line-numbered code view */}
        <div className="flex-1 overflow-auto bg-white p-2.5 font-mono text-[11.5px] leading-[1.6] text-slate-800">
          <table className="w-full border-collapse">
            <tbody>
              {lines.map((line, idx) => (
                <tr key={idx} className="hover:bg-slate-50">
                  <td className="select-none pr-3 text-right text-slate-400 w-8 align-top tabular-nums">
                    {idx + 1}
                  </td>
                  <td className="whitespace-pre text-slate-900">
                    {highlightLine(line, current.lang)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
