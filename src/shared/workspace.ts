export interface WorkspaceTool {
  name: string
  description?: string
  inputSchema: { type: 'object'; [key: string]: unknown }
}

export type McpTransportType = 'stdio' | 'streamable-http' | 'sse'
export type McpConfigScope = 'global' | 'scope'
export type McpServerSource = 'manual' | 'import' | 'detected' | 'hermes'

/** Thrown when the user declines an MCP approval dialog. Kept byte-stable for IPC callers. */
export const MCP_USER_CANCELED_MESSAGE = '用户已取消本次操作'

export interface McpServerConfigInput {
  name: string
  transport?: McpTransportType | 'auto'
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  targetScope?: McpConfigScope
  keepExistingSecrets?: boolean
}

export interface WorkspaceServerView {
  name: string
  running: boolean
  enabled?: boolean
  /** Explicit user consent to start this server on launch (never inferred from imported configs). */
  autoStart?: boolean
  needsConfig?: boolean
  transport?: McpTransportType | 'auto'
  resolvedTransport?: McpTransportType
  command?: string
  args?: string[]
  url?: string
  cwd?: string
  envKeys?: string[]
  headerKeys?: string[]
  toolCount?: number
  lastError?: string
  source?: McpServerSource
  scope?: McpConfigScope
}

export interface DetectedMcpConfig {
  path: string
  label: string
  origin: 'workspace' | 'user'
  serverCount: number
  serverNames: string[]
  newServerNames: string[]
  parseError?: string
}

export interface WorkspaceOptimizeReport {
  completedAtMs: number
  directory?: string
  trusted: boolean
  scannedFiles: number
  detectedFiles?: string[]
  importedServers: string[]
  skippedExisting: string[]
  skippedShadowed?: string[]
  malformedFiles?: Array<{ path: string; error: string }>
  startedServers: string[]
  failedServers: Array<{ name: string; error: string }>
  totalTools: number
  ready: boolean
  hermes?: {
    homeFound: boolean
    envFound: boolean
    configYamlPath?: string
    configuredAccounts: number
    loopbackState: 'active' | 'stale' | 'unconfigured'
  }
  summary: string
}

export type WorkspaceApprovalKind = 'start' | 'mcp' | 'file'

export interface WorkspaceApprovalView {
  id: string
  kind: WorkspaceApprovalKind
  ownerScope?: McpConfigScope
  serverName?: string
  tool?: string
  recipient?: string
  path?: string
}

export type WorkspaceRequest =
  | { op: 'status' | 'unbind' | 'dispose' }
  | { op: 'clearApprovals'; all?: boolean }
  | { op: 'bind'; directory?: string }
  | { op: 'import'; targetScope?: McpConfigScope; autoStart?: boolean }
  | { op: 'upsert' | 'update'; previousName?: string; server: McpServerConfigInput; autoStart?: boolean }
  | { op: 'remove'; server: string; targetScope?: McpConfigScope }
  | { op: 'importJson'; rawJson: string; targetScope?: McpConfigScope; autoStart?: boolean }
  | { op: 'start' | 'stop' | 'restart'; server: string; targetScope?: McpConfigScope }
  | { op: 'detectConfigs'; includeUserConfigs?: boolean }
  | {
      op: 'optimizeReady'
      directory?: string
      autoStart?: boolean
      includeUserConfigs?: boolean
      selectedPaths?: string[]
      bindIfMissing?: boolean
    }
  | { op: 'run'; tool: string; args: Record<string, unknown>; recipient: string }
  | { op: 'hermes'; accountId: string; configPath?: string }

export interface WorkspaceView {
  directory?: string
  trusted?: boolean
  persistedCount?: number
  servers: WorkspaceServerView[]
  tools: WorkspaceTool[]
  rememberedApprovals?: WorkspaceApprovalView[]
  detectedConfigs?: DetectedMcpConfig[]
  lastReport?: WorkspaceOptimizeReport
  canceled?: boolean
  importedCount?: number
}

export interface WorkspaceBridge {
  manage(scope: string, request: Exclude<WorkspaceRequest, { op: 'run' }>): Promise<WorkspaceView>
  run(scope: string, tool: string, args: Record<string, unknown>, recipient: string): Promise<string>
}

export const WORKSPACE_CHANNEL = 'botark:workspace'
