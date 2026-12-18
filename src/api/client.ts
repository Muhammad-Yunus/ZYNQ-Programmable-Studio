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
    throw new Error(body.error || `Request failed (${res.status})`);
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
    jsonFetch<{ project: ProjectRecord; codegen: CodegenBundle }>(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: number) =>
    jsonFetch<{ deleted: boolean; id: number }>(`/api/projects/${id}`, {
      method: 'DELETE',
    }),

  saveGraph: (id: number, nodes: SchematicNode[], edges: SchematicEdge[]) =>
    jsonFetch<{ ok: boolean; codegen: CodegenBundle }>(`/api/projects/${id}/graph`, {
      method: 'PUT',
      body: JSON.stringify({ nodes, edges }),
    }),

  savePins: (id: number, pins: PinMapping[]) =>
    jsonFetch<{ pins: PinMapping[]; codegen: CodegenBundle }>(`/api/projects/${id}/pins`, {
      method: 'PUT',
      body: JSON.stringify({ pins }),
    }),

  importHwh: (id: number, filename: string, content: string, base64Content = '') =>
    jsonFetch<{
      importedNode: SchematicNode;
      nodes: SchematicNode[];
      project?: ProjectRecord;
      codegen: CodegenBundle;
      savedArtifactPath?: string | null;
      detectedModules: string[];
    }>(`/api/projects/${id}/import-hwh`, {
      method: 'POST',
      body: JSON.stringify({ filename, content, base64Content }),
    }),

  triggerVivadoBuild: (id: number) =>
    jsonFetch<{ buildId: number; build: BuildRunRecord }>(`/api/projects/${id}/build/vivado`, {
      method: 'POST',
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
};
