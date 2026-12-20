import { desktopCopy, desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { MuseChatSessionView } from "@shared/ipc"
import { EmptyLine, Section } from "@/components/info/Section"
import { Button } from "@/components/ui/Button"
import { TextInput } from "@/components/ui/Field"
import { RefreshButton } from "@/components/muse/RefreshButton"
import { getBridge } from "@/lib/bridge"
import { cn } from "@/lib/cn"
import { cleanSidebarError, isOnlineAccountStatus } from "@/lib/sidebarCompat"
import { useBotStore } from "@/store/botStore"

function formatTime(ms: number | null): string {
  if (ms == null || ms <= 0) return "—"
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(ms)
    )
  } catch {
    return new Date(ms).toLocaleString()
  }
}

export function SessionsSection({ accountId }: { accountId: string }) {
  return <AccountSessionsSection key={accountId} accountId={accountId} />
}

function AccountSessionsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const [items, setItems] = useState<MuseChatSessionView[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [busyId, setBusyId] = useState<string>()
  const [confirmId, setConfirmId] = useState<string>()
  const [confirmOp, setConfirmOp] = useState<"archive" | "delete">()
  const [renameId, setRenameId] = useState<string>()
  const [renameTitle, setRenameTitle] = useState("")
  const [showArchived, setShowArchived] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [searchHits, setSearchHits] = useState<Array<{ id: string; sessionId?: string; text: string }> | null>(null)
  const [searching, setSearching] = useState(false)
  const connected = useBotStore((s) => isOnlineAccountStatus(s.accounts[accountId]?.status))
  const bot = useBotStore((s) => s.bots.find((b) => b.id === s.selectedBotId))
  const switchMuseSession = useBotStore((s) => s.switchMuseSession)
  const startNewMuseSession = useBotStore((s) => s.startNewMuseSession)
  const request = useRef(0)
  const searchRequest = useRef(0)
  const mounted = useRef(false)
  const composing = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted.current) return
    const muse = getBridge()?.muse
    if (!muse?.listSessions) return
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setLoading(true)
    setError(undefined)
    try {
      const next = await muse.listSessions(accountId)
      if (current()) setItems(next)
    } catch (err) {
      if (current()) setError(cleanSidebarError(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    if (connected) void refresh()
    else setLoading(false)
    return () => { request.current++ }
  }, [refresh, connected])

  useEffect(() => {
    const muse = getBridge()?.muse
    if (!muse?.onEvent) return
    return muse.onEvent((event) => {
      if (event.type === "sessions" && event.accountId === accountId) setItems(event.sessions)
    })
  }, [accountId])

  const visible = useMemo(() => {
    const list = showArchived ? items : items.filter((s) => !s.archived)
    return list
  }, [items, showArchived])

  const mutate = async (
    sessionId: string,
    mutation:
      | { op: "archive" | "unarchive" | "pin" | "unpin" | "delete"; sessionId: string }
      | { op: "rename"; sessionId: string; title: string }
  ) => {
    const muse = getBridge()?.muse
    if (!muse?.mutateSession) return
    setBusyId(sessionId)
    setError(undefined)
    try {
      await muse.mutateSession(accountId, mutation)
      if (!mounted.current) return
      setConfirmId(undefined)
      setConfirmOp(undefined)
      if (mutation.op === "rename") setRenameId(undefined)
      await refresh()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const ask = (id: string, op: "archive" | "delete") => {
    if (confirmId === id && confirmOp === op) {
      void mutate(id, { op, sessionId: id })
      return
    }
    setConfirmId(id)
    setConfirmOp(op)
  }

  const runChatSearch = async () => {
    if (searching) return
    const q = searchQuery.trim()
    if (!q) {
      setSearchHits(null)
      return
    }
    const muse = getBridge()?.muse
    if (!muse?.rpc) return
    const version = ++searchRequest.current
    const current = () => mounted.current && searchRequest.current === version
    setSearching(true)
    setError(undefined)
    try {
      const raw = await muse.rpc({ accountId, method: "chat.search", params: { query: q, limit: 20 } })
      if (!current()) return
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
      const list = (o["results"] ?? o["items"] ?? o["messages"] ?? (Array.isArray(raw) ? raw : [])) as unknown
      const hits: Array<{ id: string; sessionId?: string; text: string }> = []
      if (Array.isArray(list)) {
        for (const r of list.slice(0, 20)) {
          if (!r || typeof r !== "object") continue
          const row = r as Record<string, unknown>
          const text = String(row["snippet"] ?? row["text"] ?? row["content"] ?? row["display_text"] ?? "").slice(0, 180)
          if (!text) continue
          hits.push({
            id: String(row["id"] ?? row["message_id"] ?? hits.length),
            sessionId: typeof row["session_id"] === "string" ? (row["session_id"] as string) : undefined,
            text
          })
        }
      }
      setSearchHits(hits)
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (current()) setSearching(false)
    }
  }

  return (
    <Section
      title={desktopCopy("会话", "Session")}
      count={visible.length || undefined}
      action={<RefreshButton loading={loading} onClick={() => void refresh()} />}
    >
      {error && <p className="pb-1 text-[12px] text-status-error">{desktopNotice(error)}</p>}
      <div className="mb-2 flex gap-1.5">
        <TextInput
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            if (!e.target.value.trim()) setSearchHits(null)
          }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={(e) => {
            if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === "Enter") void runChatSearch()
          }}
          placeholder={desktopCopy("搜索聊天内容…", "Search for chat content…")}
          aria-label={desktopCopy("搜索聊天内容", "Search for chat content")}
          className="h-7 flex-1 text-[12px]"
        />
        <Button size="sm" variant="secondary" disabled={searching} onClick={() => void runChatSearch()}>{desktopCopy("搜索", "Search")}</Button>
        {bot && (
          <Button
            size="sm"
            variant="secondary"
            disabled={Boolean(busyId)}
            onClick={() => {
              setBusyId("__new__")
              void startNewMuseSession(bot.id).finally(() => {
                if (!mounted.current) return
                setBusyId(undefined)
                void refresh()
              })
            }}
          >{desktopCopy("+ 新建", "+ New")}</Button>
        )}
        {items.some((s) => s.archived) && (
          <Button size="sm" variant="ghost" onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? desktopCopy("隐藏归档", "Hide archived") : desktopCopy("已归档", "Archived")}
          </Button>
        )}
      </div>
      {searchHits && (
        <div className="mb-2 rounded-lg border border-line bg-surface p-2 text-[12px]">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium text-ink-secondary">{desktopCopy("搜索结果 (", "Search results (")}{searchHits.length})</span>
            <button
              type="button"
              onClick={() => setSearchHits(null)}
              className="text-[11px] text-ink-muted hover:text-ink"
            >{desktopCopy("关闭", "Close")}</button>
          </div>
          {searchHits.length === 0 ? (
            <p className="text-ink-muted">{desktopCopy("无匹配聊天记录", "No matching chat messages")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {searchHits.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2 rounded bg-hover px-2 py-1">
                  <span className="min-w-0 truncate text-ink">{h.text}</span>
                  {h.sessionId && bot && (
                    <Button
                      size="sm"
                      onClick={() => {
                        setBusyId(h.sessionId!)
                        void switchMuseSession(bot.id, h.sessionId!).finally(() => {
                          if (mounted.current) setBusyId(undefined)
                        })
                      }}
                    >{desktopCopy("打开", "Open")}</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {visible.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy("加载会话…", "Loading sessions…") : desktopCopy("暂无会话", "No sessions yet")}</EmptyLine>
      ) : (
        <ul className="flex flex-col gap-2">
          {visible.map((item) => {
            const confirmingArchive = confirmId === item.id && confirmOp === "archive"
            const confirmingDelete = confirmId === item.id && confirmOp === "delete"
            const renaming = renameId === item.id
            const isActive = bot?.activeSessionId === item.id
            return (
              <li
                key={item.id}
                className={cn(
                  "rounded-lg border p-2.5 transition-colors",
                  isActive
                    ? "border-accent-600/60 bg-accent-50/30"
                    : "border-line/60 bg-surface/40"
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {renaming ? (
                      <div className="flex gap-1.5">
                        <TextInput
                          value={renameTitle}
                          onChange={(e) => setRenameTitle(e.target.value)}
                          aria-label={desktopCopy("会话标题", "Session Title")}
                          className="h-7 text-[13px]"
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!renameTitle.trim() || busyId === item.id}
                          onClick={() =>
                            void mutate(item.id, {
                              op: "rename",
                              sessionId: item.id,
                              title: renameTitle.trim()
                            })
                          }
                        >{desktopCopy("保存", "Save")}</Button>
                        <Button size="sm" onClick={() => setRenameId(undefined)}>{desktopCopy("取消", "Cancel")}</Button>
                      </div>
                    ) : (
                      <p className="truncate text-[13px] font-medium text-ink">{item.title}</p>
                    )}
                    {item.preview && (
                      <p className="mt-0.5 truncate text-[12px] text-ink-secondary">{item.preview}</p>
                    )}
                    <p className="mt-0.5 text-[11px] text-ink-muted">
                      {formatTime(item.updatedAtMs)}
                      {isActive ? desktopCopy(" · 当前会话", "• Current session") : ""}
                      {item.pinned ? desktopCopy(" · 置顶", " · Pinned") : ""}
                      {item.archived ? desktopCopy(" · 已归档", "• Archived") : ""}
                    </p>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {bot && (
                    <Button
                      size="sm"
                      variant={isActive ? "secondary" : "primary"}
                      disabled={busyId === item.id}
                      onClick={() => {
                        setBusyId(item.id)
                        void switchMuseSession(bot.id, item.id).finally(() => {
                          if (mounted.current) setBusyId(undefined)
                        })
                      }}
                    >
                      {isActive ? desktopCopy("刷新历史", "Refresh History") : desktopCopy("打开对话", "Open conversation")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={busyId === item.id}
                    onClick={() =>
                      void mutate(item.id, {
                        op: item.pinned ? "unpin" : "pin",
                        sessionId: item.id
                      })
                    }
                  >
                    {item.pinned ? desktopCopy("取消置顶", "Unpin") : desktopCopy("置顶", "Pin")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={busyId === item.id}
                    onClick={() => {
                      setRenameId(item.id)
                      setRenameTitle(item.title)
                    }}
                  >{desktopCopy("重命名", "Rename")}</Button>
                  <Button
                    size="sm"
                    variant={confirmingArchive ? "primary" : undefined}
                    disabled={busyId === item.id}
                    onClick={() =>
                      item.archived
                        ? void mutate(item.id, { op: "unarchive", sessionId: item.id })
                        : ask(item.id, "archive")
                    }
                  >
                    {item.archived
                      ? desktopCopy("取消归档", "Unarchive")
                      : confirmingArchive
                        ? desktopCopy("再点一次确认归档", "Click again to archive")
                        : desktopCopy("归档", "Archive")}
                  </Button>
                  <Button
                    size="sm"
                    variant={confirmingDelete ? "danger-confirm" : "danger"}
                    disabled={busyId === item.id}
                    onClick={() => ask(item.id, "delete")}
                  >
                    {confirmingDelete ? desktopCopy("再点一次确认删除", "Click again to confirm deletion") : desktopCopy("删除", "Delete")}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}
