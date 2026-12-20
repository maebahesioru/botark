/** Types shared by the Today (today.ai) adapter, preload bridge and main-process client. */

export interface TodayAuthStatus {
  accountId: string
  signedIn: boolean
  displayName?: string
  handle?: string
  detail?: string
  /** Active Today thread for this account (for background message polling). */
  threadId?: string
}

export interface TodayImportRequest {
  accountId: string
}

export interface TodaySendRequest {
  accountId: string
  text: string
  /** Continue an existing Today thread; omit to start a new one. */
  threadId?: string
}

export type TodaySendResult =
  | { ok: true; threadId: string; messageId: string; clientMessageId: string }
  | { ok: false; status: number; message: string }

export interface TodayMessageView {
  id: string
  role: string
  content: string
  isFinal: boolean
  clientMessageId?: string
  createdAt?: string
}

export interface TodayMessagesRequest {
  accountId: string
  threadId: string
}

export type TodayMessagesResult =
  | { ok: true; messages: TodayMessageView[] }
  | { ok: false; status: number; message: string }

export interface TodayRpcRequest {
  accountId: string
  /** Named read ops, or 'call' for a raw /v1|/v2|/v3 JSON request. */
  op: 'status' | 'agent' | 'user' | 'connectors' | 'tasks' | 'recommendations' | 'memories' | 'automations' | 'skills' | 'plans' | 'billing' | 'call'
  /** 'call' only: HTTP method (default GET, or POST when body is set). */
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** 'call' only: path starting with /v1/, /v2/ or /v3/. */
  path?: string
  /** 'call' only: query parameters. */
  query?: Record<string, string>
  /** 'call' only: JSON request body. */
  body?: unknown
}

export type TodayRpcResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; message: string }
