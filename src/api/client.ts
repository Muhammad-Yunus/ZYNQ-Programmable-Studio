import type {
  BuildRunRecord,
  CodegenBundle,
  PinMapping,
  ProjectDetailResponse,
  ProjectRecord,
  SchematicEdge,
  SchematicNode,
  ToolchainStatusResponse,
} from '../shared/types';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const baseMsg =
      body.error ||
      (res.status === 404 && url.includes('/debug/')
        ? `Debug endpoint not found (404): ${url}. Restart the Node backend server (stop old process on port 3000, then run npm run dev / npm start) so new /api/projects/:id/debug/* routes are loaded.`
        : `Request failed (${res.status})`);
    const withTrace = body.traceId ? `${baseMsg} [trace:${body.traceId}]` : baseMsg;
    throw new Error(withTrace);
  }
  return res.json() as Promise<T>;
}

export const api = {
  listProjects: () => jsonFetch<ProjectRecord[]>('/api/projects'),

  createProject: (payload: {
    name: string;
    description: string;
    template: string;
    sshHost?: string;
    uartPort?: string;
    clockFreqMhz?: number;
  }) =>
    jsonFetch<ProjectRecord>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  duplicateProject: (id: number) =>
    jsonFetch<ProjectRecord>(`/api/projects/${id}/duplicate`, {
      method: 'POST',
    }),

  getProject: (id: number) => jsonFetch<ProjectDetailResponse>(`/api/projects/${id}`),

  updateProject: (
    id: number,
    payload: Partial<
      Pick<
        ProjectRecord,
        | 'name'
        | 'description'
        | 'sshHost'
        | 'uartPort'
        | 'jtagServer'
        | 'clockFreqMhz'
        | 'toolchainMode'
        | 'status'
      >
    >
  ) =>
    jsonFetch<{
      project: ProjectRecord;
      codegen: CodegenBundle;
      cacheStatus?: import('../shared/types').BuildCacheStatus;
    }>(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: number) =>
    jsonFetch<{ deleted: boolean; id: number }>(`/api/projects/${id}`, {
      method: 'DELETE',
    }),

  saveGraph: (id: number, nodes: SchematicNode[], edges: SchematicEdge[]) =>
    jsonFetch<{
      ok: boolean;
      codegen: CodegenBundle;
      cacheStatus?: import('../shared/types').BuildCacheStatus;
    }>(`/api/projects/${id}/graph`, {
      method: 'PUT',
      body: JSON.stringify({ nodes, edges }),
    }),

  savePins: (id: number, pins: PinMapping[]) =>
    jsonFetch<{
      pins: PinMapping[];
      codegen: CodegenBundle;
      cacheStatus?: import('../shared/types').BuildCacheStatus;
    }>(`/api/projects/${id}/pins`, {
      method: 'PUT',
      body: JSON.stringify({ pins }),
    }),

  importHwh: (id: number, filename: string, content: string, base64Content = '') =>
    jsonFetch<{
      importedNode: SchematicNode;
      nodes: SchematicNode[];
      project?: ProjectRecord;
      codegen: CodegenBundle;
      cacheStatus?: import('../shared/types').BuildCacheStatus;
      savedArtifactPath?: string | null;
      detectedModules: string[];
    }>(`/api/projects/${id}/import-hwh`, {
      method: 'POST',
      body: JSON.stringify({ filename, content, base64Content }),
    }),

  triggerVivadoBuild: (id: number, options?: { forceRebuild?: boolean }) =>
    jsonFetch<{ buildId: number; build: BuildRunRecord }>(`/api/projects/${id}/build/vivado`, {
      method: 'POST',
      body: JSON.stringify({ forceRebuild: Boolean(options?.forceRebuild) }),
    }),

  triggerVitisBuild: (id: number) =>
    jsonFetch<{ buildId: number; build: BuildRunRecord }>(`/api/projects/${id}/build/vitis`, {
      method: 'POST',
    }),

  triggerFlash: (
    id: number,
    transport: 'jtag_pl' | 'jtag_all' | 'jtag' | 'ssh' | 'uart' | 'both' = 'jtag_all'
  ) =>
    jsonFetch<{ buildId: number; build: BuildRunRecord }>(`/api/projects/${id}/flash`, {
      method: 'POST',
      body: JSON.stringify({ transport }),
    }),

  listBuilds: (id: number) => jsonFetch<BuildRunRecord[]>(`/api/projects/${id}/builds`),

  listVersions: (id: number) =>
    jsonFetch<import('../shared/types').ProjectVersionRecord[]>(`/api/projects/${id}/versions`),

  createVersion: (id: number, label: string, note = '') =>
    jsonFetch<import('../shared/types').ProjectVersionRecord>(`/api/projects/${id}/versions`, {
      method: 'POST',
      body: JSON.stringify({ label, note }),
    }),

  restoreVersion: (id: number, versionId: number, createBackup = true) =>
    jsonFetch<import('../shared/types').ProjectVersionRestoreResponse>(
      `/api/projects/${id}/versions/${versionId}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ createBackup }),
      }
    ),

  deleteVersion: (id: number, versionId: number) =>
    jsonFetch<{ deleted: boolean; id: number }>(`/api/projects/${id}/versions/${versionId}`, {
      method: 'DELETE',
    }),

  getToolchainStatus: () => jsonFetch<ToolchainStatusResponse>('/api/toolchain/status'),

  verifyToolchain: () =>
    jsonFetch<import('../shared/types').ToolchainVerifyResponse>('/api/toolchain/verify', {
      method: 'POST',
    }),

  scanJtagProbes: (jtagServer = 'tcp:127.0.0.1:3121') =>
    jsonFetch<import('../shared/types').JtagProbeScanResponse>('/api/toolchain/jtag-scan', {
      method: 'POST',
      body: JSON.stringify({ jtagServer }),
    }),

  debugDiagnose: (id: number) =>
    jsonFetch<import('../shared/types').DebugDiagnoseResponse>(`/api/projects/${id}/debug/diagnose`, {
      method: 'POST',
    }),

  debugProbe: (id: number, payload: { nodeId?: string; address?: string; wordCount?: number }) =>
    jsonFetch<import('../shared/types').DebugProbeResponse>(`/api/projects/${id}/debug/probe`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  debugSymbols: (id: number) =>
    jsonFetch<import('../shared/types').DebugSymbolsResponse>(`/api/projects/${id}/debug/symbols`),

  debugControl: (
    id: number,
    payload: {
      action: import('../shared/types').DebugControlAction;
      symbol?: string;
      breakpoints?: string[];
    }
  ) =>
    jsonFetch<import('../shared/types').DebugControlResponse>(`/api/projects/${id}/debug/control`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  debugIlaInfo: (id: number) =>
    jsonFetch<import('../shared/types').IlaInfoResponse>(`/api/projects/${id}/debug/ila/info`),

  debugIlaCapture: (
    id: number,
    payload: { triggerProbe?: string; operator?: string; triggerValue?: string }
  ) =>
    jsonFetch<import('../shared/types').IlaCaptureResponse>(`/api/projects/${id}/debug/ila/capture`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
