import type { MenuItemConstructorOptions } from 'electron'
import { displayLocaleFromTag } from '@shared/displayLocale'

/** Keep the standard macOS editing and window commands alongside Settings. */
export function settingsMenuTemplate(
  appName: string,
  openSettings: () => void,
  locale = 'en'
): MenuItemConstructorOptions[] {
  const displayLocale = displayLocaleFromTag(locale)
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: displayLocale === 'zh'
            ? '设置…'
            : displayLocale === 'ja'
              ? '設定…'
              : displayLocale === 'es'
                ? 'Ajustes…'
                : displayLocale === 'ko'
                  ? '설정…'
                  : displayLocale === 'ca'
                    ? 'Configuració…'
                    : 'Settings…',
          accelerator: 'Command+,',
          click: openSettings
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help' }
  ]
}

/** Coalesce invocations until React has installed its Settings listener. */
export function createSettingsRequestQueue(send: () => void) {
  let ready = false
  let pending = false
  return {
    request() {
      if (ready) send()
      else pending = true
    },
    rendererReady() {
      ready = true
      if (!pending) return
      pending = false
      send()
    },
    rendererUnavailable() {
      ready = false
    }
  }
}
