import { afterEach, describe, expect, it } from 'vitest'
import { usePrefsStore } from '@/store/prefsStore'
import { desktopCopy, desktopNotice, desktopPair } from './desktopCopy'

afterEach(() => usePrefsStore.getState().setLocale('en'))

describe('desktop localization', () => {
  it('switches known labels without changing the original Chinese', () => {
    usePrefsStore.getState().setLocale('en')
    expect(desktopCopy('默认浏览器授权', 'Sign in with your browser')).toBe('Sign in with your browser')
    usePrefsStore.getState().setLocale('zh')
    expect(desktopCopy('默认浏览器授权', 'Sign in with your browser')).toBe('默认浏览器授权')
  })
  it('keeps dynamic values and their punctuation unchanged', () => {
    usePrefsStore.getState().setLocale('en')
    expect(desktopCopy('打开 {0}', 'Open {0}', ['文件 & notes'])).toBe('Open 文件 & notes')
    expect(desktopNotice('这个任意文本应保持不变')).toBe('这个任意文本应保持不变')
  })
  it('localizes Antigravity/Gemini/Grok provider diagnostics for ja', () => {
    usePrefsStore.getState().setLocale('ja')
    expect(desktopNotice('remote agents are not available for this account yet')).toContain('リモートエージェント')
    expect(desktopNotice('Gemini HTTP 429')).toBe('Gemini のリクエストが失敗しました（HTTP 429）。少し待って再試行してください。')
    expect(desktopNotice('Grok ConnectRPC 403 (permission_denied): {"code":"permission_denied","message":"Grok Bot requires an Ultra subscription or a Premium self-serve team seat"}')).toContain('Ultra')
  })

  it('localizes Electron remote-method load failures for ja', () => {
    usePrefsStore.getState().setLocale('ja')
    const raw = "Error invoking remote method 'bothub:dot:open-login': Error: ERR_FAILED (-2) loading 'https://chatgpt.com/dots'"
    expect(desktopNotice(raw)).toBe('読み込めませんでした（chatgpt.com）。ネットワークかプロキシを確認して再試行してください。')
    expect(desktopNotice('该账号当前套餐未开通 Dot (/backend-api/tbo 404)，请选用 promax / pro / team 账号')).toContain('Dot')
  })

  it('translates known diagnostics only when English is selected', () => {
    const original = '已送达，但没有收到回复'
    usePrefsStore.getState().setLocale('en')
    expect(desktopNotice(original)).toBe('Delivered, but no reply received')
    usePrefsStore.getState().setLocale('zh')
    expect(desktopNotice(original)).toBe(original)
  })
  it('translates room limits and delivery notices without changing member names', () => {
    usePrefsStore.getState().setLocale('en')
    expect(desktopNotice('已达 1 轮上限，待回复：@成员 A')).toBe('Round limit reached (1). Still awaiting: @成员 A')
    expect(desktopNotice('成员 A 本轮未送达。')).toBe('The message wasn’t delivered to 成员 A.')
    expect(desktopNotice('目录：项目 A')).toBe('目录：项目 A')
    const unknown = "Error invoking remote method 'bothub:grok:rpc': Error: 自定义错误"
    expect(desktopNotice(unknown)).toBe(unknown)
    expect(desktopNotice("Error invoking remote method 'bothub:grok:rpc': Error: 已送达，但没有收到回复")).toBe('Delivered, but no reply received')
  })
  it('localizes native IPC validation failures without losing the server name', () => {
    usePrefsStore.getState().setLocale('en')
    const raw = "Error invoking remote method 'botark:workspace': Error: 无效的 MCP 服务 URL（Example）：url 必须为字符串"
    expect(desktopNotice(raw)).toBe('Invalid URL for MCP server “Example”: the URL must be a string.')
    expect(desktopNotice("Error invoking remote method 'botark:workspace': Error: 非内置消息")).toBe(
      "Error invoking remote method 'botark:workspace': Error: 非内置消息"
    )
  })

  it('translates static and parameterized notices into Japanese while preserving brand names and values', () => {
    usePrefsStore.getState().setLocale('ja')
    expect(desktopNotice('未找到 cloudflared，无法发布临时公网门户')).toBe(
      'cloudflared が見つかりませんでした。一時ポータルは公開されませんでした。'
    )
    expect(desktopNotice('已送达，但没有收到回复')).toBe('配信されましたが、返信がありません')
    expect(desktopNotice('已达 1 轮上限，待回复：@成员 A')).toBe('ラウンド上限 (1) に達しました。返信待ち: @成员 A')
    expect(desktopNotice('成员 A 本轮未送达。')).toBe('成员 A にメッセージを配信できませんでした。')
    expect(desktopNotice('MCP 服务「filesystem」正在启动中，请稍候')).toBe(
      'MCP サーバー「filesystem」を起動中です。しばらくお待ちください。'
    )
    expect(desktopNotice("Error invoking remote method 'botark:workspace': Error: 无效的 MCP 服务 URL（Example）：url 必须为字符串")).toBe(
      'MCP サーバー「Example」の URL が無効です: URL は文字列である必要があります。'
    )
    expect(desktopNotice('这个任意文本应保持不变')).toBe('这个任意文本应保持不变')
  })

  it('interpolates desktopCopy values after looking up the Japanese template', () => {
    usePrefsStore.getState().setLocale('ja')
    expect(desktopCopy('已同步 {0} 个 Bot 到左侧列表', 'Synced {0} bots to the sidebar.', [5])).toBe(
      '5 個のボットをサイドバーに同期しました。'
    )
    expect(desktopCopy('第 {0}/{1} 轮', 'Turn {0}/{1}', [2, 4])).toBe('2/4 ターン目')
    expect(desktopCopy('代码', 'Code')).toBe('コード')
    expect(desktopCopy('未收到回复', 'No reply')).toBe('返信なし')
    expect(desktopCopy('已加密保存：{0}', 'Saved encrypted: {0}', ['API_KEY, TOKEN'])).toBe('暗号化して保存: API_KEY, TOKEN')
    usePrefsStore.getState().setLocale('zh')
    expect(desktopCopy('已加密保存：{0}', 'Saved encrypted: {0}', ['API_KEY, TOKEN'])).toBe('已加密保存：API_KEY, TOKEN')
    usePrefsStore.getState().setLocale('en')
    expect(desktopCopy('已加密保存：{0}', 'Saved encrypted: {0}', ['API_KEY, TOKEN'])).toBe('Saved encrypted: API_KEY, TOKEN')
  })

  it('translates static and parameterized notices into Spanish while preserving brand names and values', () => {
    usePrefsStore.getState().setLocale('es')
    expect(desktopNotice('已送达，但没有收到回复')).toBe('Entregado, pero no se recibió respuesta')
    expect(desktopNotice('已达 1 轮上限，待回复：@成员 A')).toBe('Límite de rondas alcanzado (1). Todavía esperando: @成员 A')
    expect(desktopNotice('成员 A 本轮未送达。')).toBe('El mensaje no se ha entregado a 成员 A.')
    expect(desktopNotice('MCP 服务「filesystem」正在启动中，请稍候')).toBe(
      'El servidor MCP «filesystem» se está iniciando. Espera un momento.'
    )
    expect(desktopNotice("Error invoking remote method 'botark:workspace': Error: 无效的 MCP 服务 URL（Example）：url 必须为字符串")).toBe(
      'URL no válida para el servidor MCP «Example»: la URL debe ser una cadena de texto.'
    )
    expect(desktopNotice('这个任意文本应保持不变')).toBe('这个任意文本应保持不变')
  })

  it('interpolates desktopCopy values after looking up the Spanish template', () => {
    usePrefsStore.getState().setLocale('es')
    expect(desktopCopy('已同步 {0} 个 Bot 到左侧列表', 'Synced {0} bots to the sidebar.', [5])).toBe(
      'Se han sincronizado 5 bots en la barra lateral.'
    )
    expect(desktopCopy('第 {0}/{1} 轮', 'Turn {0}/{1}', [2, 4])).toBe('Turno 2/4')
    expect(desktopCopy('代码', 'Code')).toBe('Código')
    expect(desktopCopy('未收到回复', 'No reply')).toBe('Sin respuesta')
  })

  it('translates static and parameterized notices into Korean while preserving brand names and values', () => {
    usePrefsStore.getState().setLocale('ko')
    expect(desktopNotice('未找到 cloudflared，无法发布临时公网门户')).toBe(
      'cloudflared를 찾지 못했어요. 임시 포털이 게시되지 않았어요.'
    )
    expect(desktopNotice('已送达，但没有收到回复')).toBe('전달되었지만 답장을 받지 못했어요')
    expect(desktopNotice('已达 1 轮上限，待回复：@成员 A')).toBe('라운드 한도에 도달했어요 (1). 아직 대기 중: @成员 A')
    expect(desktopNotice('成员 A 本轮未送达。')).toBe('메시지가 成员 A에게 전달되지 않았어요.')
    expect(desktopNotice('MCP 服务「filesystem」正在启动中，请稍候')).toBe(
      'MCP 서버 “filesystem”을 시작하는 중이에요. 잠시 기다려 주세요.'
    )
    expect(desktopNotice("Error invoking remote method 'botark:workspace': Error: 无效的 MCP 服务 URL（Example）：url 必须为字符串")).toBe(
      'MCP 서버 “Example”의 URL이 올바르지 않아요: URL은 문자열이어야 해요.'
    )
    expect(desktopNotice('这个任意文本应保持不变')).toBe('这个任意文本应保持不变')
  })

  it('interpolates desktopCopy values after looking up the Korean template', () => {
    usePrefsStore.getState().setLocale('ko')
    expect(desktopCopy('已同步 {0} 个 Bot 到左侧列表', 'Synced {0} bots to the sidebar.', [5])).toBe(
      '봇 5개를 사이드바에 동기화했어요.'
    )
    expect(desktopCopy('第 {0}/{1} 轮', 'Turn {0}/{1}', [2, 4])).toBe('턴 2/4')
    expect(desktopCopy('代码', 'Code')).toBe('코드')
    expect(desktopCopy('未收到回复', 'No reply')).toBe('답장 없음')
  })

  it('falls back to English rather than Chinese for unknown desktopPair keys in ja, es, and ko', () => {
    const unknown = () => desktopPair('未翻译提示「{0}」', 'Untranslated hint "{0}"', ['demo'])
    usePrefsStore.getState().setLocale('zh')
    expect(unknown()).toBe('未翻译提示「demo」')
    expect(desktopPair('默认浏览器授权', 'Sign in with your browser')).toBe('默认浏览器授权')
    usePrefsStore.getState().setLocale('en')
    expect(unknown()).toBe('Untranslated hint "demo"')
    usePrefsStore.getState().setLocale('ja')
    expect(desktopPair('默认浏览器授权', 'Sign in with your browser')).toBe('ブラウザでサインイン')
    expect(desktopPair('已加密保存：{0}', 'Saved encrypted: {0}', ['API_KEY'])).toBe('暗号化して保存: API_KEY')
    expect(unknown()).toBe('Untranslated hint "demo"')
    usePrefsStore.getState().setLocale('es')
    expect(desktopPair('默认浏览器授权', 'Sign in with your browser')).toBe('Iniciar sesión con tu navegador')
    expect(unknown()).toBe('Untranslated hint "demo"')
    usePrefsStore.getState().setLocale('ko')
    expect(desktopPair('默认浏览器授权', 'Sign in with your browser')).toBe('브라우저로 로그인')
    expect(desktopPair('已加密保存：{0}', 'Saved encrypted: {0}', ['API_KEY'])).toBe('암호화해 저장함: API_KEY')
    expect(unknown()).toBe('Untranslated hint "demo"')
  })
})
