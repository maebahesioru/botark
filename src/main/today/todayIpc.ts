import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { TODAY_CHANNELS } from '@shared/ipc'
import type { TodayImportRequest, TodayMessagesRequest, TodayRpcRequest, TodaySendRequest } from '@shared/today'
import {
  todayAuthStatus,
  todayClearAuth,
  todayImportCredentials,
  todayListAccounts,
  todayListMessages,
  todayCancelLogin,
  todayOpenLogin,
  todayRpc,
  todaySendMessage
} from './todayClient'

let registered = false

export function registerTodayIpc(getWindow: () => BrowserWindow | null): void {
  if (registered) return
  registered = true
  const guard = (event: IpcMainInvokeEvent): void => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Desktop window required')
    }
  }
  const handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: never[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      guard(event)
      return (listener as (event: IpcMainInvokeEvent, ...rest: unknown[]) => unknown)(event, ...args)
    })
  }

  handle(TODAY_CHANNELS.authStatus, (_event, accountId: unknown) => {
    if (typeof accountId !== 'string' || !accountId) throw new TypeError('accountId must be a string')
    return todayAuthStatus(accountId)
  })
  handle(TODAY_CHANNELS.listAccounts, () => todayListAccounts())
  handle(TODAY_CHANNELS.importCredentials, (_event, request: TodayImportRequest) => {
    const accountId = request && typeof request.accountId === 'string' ? request.accountId : ''
    if (!accountId) throw new TypeError('accountId must be a string')
    return todayImportCredentials(accountId)
  })
  handle(TODAY_CHANNELS.clearAuth, (_event, accountId: unknown) => {
    if (typeof accountId !== 'string' || !accountId) throw new TypeError('accountId must be a string')
    return todayClearAuth(accountId)
  })
  handle(TODAY_CHANNELS.sendMessage, (_event, request: TodaySendRequest) => {
    const accountId = request && typeof request.accountId === 'string' ? request.accountId : ''
    const text = request && typeof request.text === 'string' ? request.text : ''
    if (!accountId) throw new TypeError('accountId must be a string')
    return todaySendMessage(accountId, text, request?.threadId)
  })
  handle(TODAY_CHANNELS.messages, (_event, request: TodayMessagesRequest) => {
    const accountId = request && typeof request.accountId === 'string' ? request.accountId : ''
    const threadId = request && typeof request.threadId === 'string' ? request.threadId : ''
    if (!accountId || !threadId) throw new TypeError('accountId and threadId are required')
    return todayListMessages(accountId, threadId)
  })

  handle(TODAY_CHANNELS.rpc, (_event, request: TodayRpcRequest) => {
    const accountId = request && typeof request.accountId === 'string' ? request.accountId : ''
    if (!accountId) throw new TypeError('accountId must be a string')
    return todayRpc(accountId, request.op, request)
  })

  handle(TODAY_CHANNELS.cancelLogin, (_event, accountId: unknown) => {
    if (typeof accountId !== 'string' || !accountId) throw new TypeError('accountId must be a string')
    todayCancelLogin(accountId)
  })
  handle(TODAY_CHANNELS.openLogin, (_event, accountId: unknown) => {
    if (typeof accountId !== 'string' || !accountId) throw new TypeError('accountId must be a string')
    return todayOpenLogin(accountId)
  })
}
