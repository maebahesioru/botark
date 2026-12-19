import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveUserDataDir, type UserDataDirContext } from './portableDataDir'

let root = ''
const readOnlyDirs: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'botark-portable-'))
})

afterEach(() => {
  for (const dir of readOnlyDirs.splice(0)) {
    chmodSync(dir, 0o755)
  }
  rmSync(root, { recursive: true, force: true })
})

function makeReadOnly(dir: string): void {
  mkdirSync(dir, { recursive: true })
  readOnlyDirs.push(dir)
  chmodSync(dir, 0o555)
}

function makeContext(overrides: Partial<UserDataDirContext> = {}): UserDataDirContext {
  const appDataPath = join(root, 'appData')
  return {
    argv: [],
    env: {},
    platform: 'win32',
    execPath: join(root, 'extracted', 'BotArk.exe'),
    exePath: join(root, 'bin', 'BotArk.exe'),
    appDataPath,
    defaultUserDataPath: join(appDataPath, 'botark'),
    ...overrides
  }
}

function seedLegacyBothub(appDataPath: string): string {
  const legacy = join(appDataPath, 'bothub')
  mkdirSync(join(legacy, 'Partitions'), { recursive: true })
  return legacy
}

describe('resolveUserDataDir', () => {
  it('creates BotArkData under PORTABLE_EXECUTABLE_DIR on Windows', () => {
    const portableExeDir = join(root, 'PortableDrive')
    mkdirSync(portableExeDir)
    const ctx = makeContext({
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    })

    const result = resolveUserDataDir(ctx)

    expect(result).toEqual({
      source: 'portable',
      dir: join(portableExeDir, 'BotArkData')
    })
    expect(readdirSync(join(portableExeDir, 'BotArkData'))).toEqual([])
  })

  it('prefers PORTABLE_EXECUTABLE_DIR over a marker next to the extracted exe', () => {
    const portableExeDir = join(root, 'PortableDrive')
    const extractedDir = join(root, 'extracted')
    mkdirSync(portableExeDir)
    mkdirSync(extractedDir)
    writeFileSync(join(extractedDir, '.botark-portable'), '')

    const result = resolveUserDataDir(makeContext({
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    }))

    expect(result.dir).toBe(join(portableExeDir, 'BotArkData'))
  })

  it.each(['win32', 'linux'])('uses an existing BotArkData folder next to the executable on %s', (platform) => {
    const exeDir = join(root, 'bin')
    const dataDir = join(exeDir, 'BotArkData')
    mkdirSync(dataDir, { recursive: true })

    const result = resolveUserDataDir(makeContext({ platform }))

    expect(result).toEqual({ source: 'portable', dir: dataDir })
  })

  it('creates BotArkData next to the executable when a .botark-portable marker exists', () => {
    const exeDir = join(root, 'bin')
    mkdirSync(exeDir)
    writeFileSync(join(exeDir, '.botark-portable'), '')

    const result = resolveUserDataDir(makeContext())

    expect(result).toEqual({ source: 'portable', dir: join(exeDir, 'BotArkData') })
    expect(existsSync(join(exeDir, 'BotArkData'))).toBe(true)
  })

  it('stays on default userData when no marker or BotArkData folder exists next to the executable', () => {
    const ctx = makeContext()
    mkdirSync(join(root, 'bin'))

    expect(resolveUserDataDir(ctx)).toEqual({
      source: 'default',
      dir: ctx.defaultUserDataPath
    })
  })

  it('detects a sibling BotArkData folder next to BotArk.app on macOS', () => {
    const dataDir = join(root, 'BotArkData')
    const execPath = join(root, 'BotArk.app', 'Contents', 'MacOS', 'BotArk')
    mkdirSync(dataDir)

    const result = resolveUserDataDir(makeContext({ platform: 'darwin', execPath }))

    expect(result).toEqual({ source: 'portable', dir: dataDir })
  })

  it('creates BotArkData next to BotArk.app on macOS when .botark-portable exists', () => {
    const execPath = join(root, 'BotArk.app', 'Contents', 'MacOS', 'BotArk')
    mkdirSync(join(root, 'BotArk.app', 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(root, '.botark-portable'), '')

    const result = resolveUserDataDir(makeContext({ platform: 'darwin', execPath }))

    expect(result).toEqual({ source: 'portable', dir: join(root, 'BotArkData') })
    expect(existsSync(join(root, 'BotArkData'))).toBe(true)
  })

  it('ignores markers inside the macOS bundle or outside a .app bundle', () => {
    const appMacos = join(root, 'BotArk.app', 'Contents', 'MacOS')
    mkdirSync(appMacos, { recursive: true })
    writeFileSync(join(appMacos, '.botark-portable'), '')

    expect(resolveUserDataDir(makeContext({ platform: 'darwin', execPath: join(appMacos, 'BotArk') })).source)
      .toBe('default')

    const bareDir = join(root, 'bare')
    mkdirSync(bareDir)
    writeFileSync(join(bareDir, '.botark-portable'), '')
    expect(resolveUserDataDir(makeContext({ platform: 'darwin', execPath: join(bareDir, 'BotArk') })).source)
      .toBe('default')
  })

  it('lets an explicit --user-data-dir CLI arg win over portable mode and legacy migration', () => {
    const portableExeDir = join(root, 'PortableDrive')
    const cliDir = join(root, 'CliData')
    const exeDir = join(root, 'bin')
    mkdirSync(portableExeDir)
    mkdirSync(exeDir)
    writeFileSync(join(exeDir, '.botark-portable'), '')
    seedLegacyBothub(join(root, 'appData'))

    const equalsArg = resolveUserDataDir(makeContext({
      argv: ['BotArk.exe', `--user-data-dir=${cliDir}`, '--open-grok-login'],
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    }))
    expect(equalsArg).toEqual({ source: 'cli', dir: cliDir })

    const spacedArg = resolveUserDataDir(makeContext({
      argv: ['BotArk.exe', '--user-data-dir', cliDir],
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    }))
    expect(spacedArg).toEqual({ source: 'cli', dir: cliDir })
  })

  it('uses the last non-empty --user-data-dir and ignores empty values', () => {
    const portableExeDir = join(root, 'PortableDrive')
    mkdirSync(portableExeDir)

    const repeated = resolveUserDataDir(makeContext({
      argv: ['BotArk.exe', '--user-data-dir=first', '--user-data-dir=second']
    }))
    expect(repeated).toEqual({ source: 'cli', dir: join(process.cwd(), 'second') })

    const empty = resolveUserDataDir(makeContext({
      argv: ['BotArk.exe', '--user-data-dir=', '--user-data-dir', '--open-grok-login'],
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    }))
    expect(empty).toEqual({ source: 'portable', dir: join(portableExeDir, 'BotArkData') })
  })

  it('takes precedence over the legacy bothub migration', () => {
    const ctx = makeContext()
    const legacy = seedLegacyBothub(ctx.appDataPath)
    const portableExeDir = join(root, 'PortableDrive')
    mkdirSync(portableExeDir)

    const result = resolveUserDataDir({
      ...ctx,
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    })

    expect(legacy).not.toBe(result.dir)
    expect(result).toEqual({ source: 'portable', dir: join(portableExeDir, 'BotArkData') })
  })

  it('takes precedence over legacy bothub migration on macOS via a sibling marker', () => {
    const execPath = join(root, 'BotArk.app', 'Contents', 'MacOS', 'BotArk')
    const ctx = makeContext({ platform: 'darwin', execPath })
    seedLegacyBothub(ctx.appDataPath)
    mkdirSync(join(root, 'BotArk.app', 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(root, '.botark-portable'), '')

    const result = resolveUserDataDir(ctx)

    expect(result).toEqual({ source: 'portable', dir: join(root, 'BotArkData') })
  })

  // Windows ignores chmod read-only bits on directories, so permission-denied
  // directory fixtures only apply on POSIX. Windows fallback is covered below.
  it.skipIf(process.platform === 'win32')('falls back to default userData with a warning when the portable parent is read-only', () => {
    const portableExeDir = join(root, 'ReadOnlyDmg')
    makeReadOnly(portableExeDir)

    const result = resolveUserDataDir(makeContext({
      env: { PORTABLE_EXECUTABLE_DIR: portableExeDir }
    }))

    expect(result.source).toBe('fallback')
    expect(result.dir).toBe(join(root, 'appData', 'botark'))
    expect(result.warning).toContain(join(portableExeDir, 'BotArkData'))
    expect(existsSync(join(portableExeDir, 'BotArkData'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('falls back to default userData with a warning when an existing BotArkData folder is read-only', () => {
    const exeDir = join(root, 'bin')
    const dataDir = join(exeDir, 'BotArkData')
    makeReadOnly(dataDir)

    const result = resolveUserDataDir(makeContext())

    expect(result.source).toBe('fallback')
    expect(result.dir).toBe(join(root, 'appData', 'botark'))
    expect(result.warning).toContain(dataDir)
  })

  it('falls back to default userData when PORTABLE_EXECUTABLE_DIR is a regular file', () => {
    const portableExeFile = join(root, 'NotADirectory')
    writeFileSync(portableExeFile, 'file')

    const result = resolveUserDataDir(makeContext({
      env: { PORTABLE_EXECUTABLE_DIR: portableExeFile }
    }))

    expect(result.source).toBe('fallback')
    expect(result.dir).toBe(join(root, 'appData', 'botark'))
    expect(result.warning).toBeDefined()
  })

  it('falls back without throwing when BotArkData is a regular file', () => {
    const exeDir = join(root, 'bin')
    mkdirSync(exeDir)
    writeFileSync(join(exeDir, '.botark-portable'), '')
    writeFileSync(join(exeDir, 'BotArkData'), 'not a directory')

    const result = resolveUserDataDir(makeContext())

    expect(result.source).toBe('fallback')
    expect(result.dir).toBe(join(root, 'appData', 'botark'))
    expect(result.warning).toBeDefined()
  })

  it('skips legacy bothub migration when portable mode falls back to default userData', () => {
    const portableExeFile = join(root, 'NotADirectory')
    writeFileSync(portableExeFile, 'file')
    const ctx = makeContext({ env: { PORTABLE_EXECUTABLE_DIR: portableExeFile } })
    const legacy = seedLegacyBothub(ctx.appDataPath)

    const result = resolveUserDataDir(ctx)

    expect(result.dir).toBe(ctx.defaultUserDataPath)
    expect(result.dir).not.toBe(legacy)
    expect(result.source).toBe('fallback')
  })

  it('keeps the legacy bothub migration when portable mode is not active', () => {
    const ctx = makeContext()
    const legacy = seedLegacyBothub(ctx.appDataPath)

    expect(resolveUserDataDir(ctx)).toEqual({ source: 'legacy', dir: legacy })

    mkdirSync(join(ctx.appDataPath, 'botark', 'Partitions'), { recursive: true })
    expect(resolveUserDataDir(ctx)).toEqual({ source: 'default', dir: ctx.defaultUserDataPath })
  })

  it('leaves no write-probe files behind in a writable portable directory', () => {
    const portableExeDir = join(root, 'PortableDrive')
    mkdirSync(portableExeDir)

    resolveUserDataDir(makeContext({ env: { PORTABLE_EXECUTABLE_DIR: portableExeDir } }))

    expect(readdirSync(join(portableExeDir, 'BotArkData'))).toEqual([])
  })

  it('uses an existing BotArkData folder next to APPIMAGE on Linux', () => {
    const appImageDir = join(root, 'Apps')
    const dataDir = join(appImageDir, 'BotArkData')
    const mountDir = join(root, 'mount', 'botark')
    mkdirSync(dataDir, { recursive: true })
    mkdirSync(mountDir, { recursive: true })
    writeFileSync(join(mountDir, '.botark-portable'), '')

    const result = resolveUserDataDir(makeContext({
      platform: 'linux',
      env: { APPIMAGE: join(appImageDir, 'BotArk.AppImage') },
      exePath: join(mountDir, 'botark')
    }))

    expect(result).toEqual({ source: 'portable', dir: dataDir })
  })

  it('creates BotArkData next to APPIMAGE on Linux when a .botark-portable marker exists', () => {
    const appImageDir = join(root, 'Apps')
    mkdirSync(appImageDir)
    writeFileSync(join(appImageDir, '.botark-portable'), '')

    const result = resolveUserDataDir(makeContext({
      platform: 'linux',
      env: { APPIMAGE: join(appImageDir, 'BotArk.AppImage') },
      exePath: join(root, 'mount', 'botark')
    }))

    expect(result).toEqual({ source: 'portable', dir: join(appImageDir, 'BotArkData') })
    expect(existsSync(join(appImageDir, 'BotArkData'))).toBe(true)
  })

  it('stays on default userData for Linux AppImage without marker or BotArkData folder', () => {
    const appImageDir = join(root, 'Apps')
    mkdirSync(appImageDir)
    const ctx = makeContext({
      platform: 'linux',
      env: { APPIMAGE: join(appImageDir, 'BotArk.AppImage') },
      exePath: join(root, 'mount', 'botark')
    })

    expect(resolveUserDataDir(ctx)).toEqual({
      source: 'default',
      dir: ctx.defaultUserDataPath
    })
  })

  it('falls back to exePath when APPIMAGE is blank on Linux or when platform is not Linux', () => {
    const exeDir = join(root, 'bin')
    const appImageDir = join(root, 'Apps')
    mkdirSync(join(exeDir, 'BotArkData'), { recursive: true })
    mkdirSync(join(appImageDir, 'BotArkData'), { recursive: true })

    expect(resolveUserDataDir(makeContext({
      platform: 'linux',
      env: { APPIMAGE: '   ' },
      exePath: join(exeDir, 'botark')
    }))).toEqual({ source: 'portable', dir: join(exeDir, 'BotArkData') })

    expect(resolveUserDataDir(makeContext({
      platform: 'win32',
      env: { APPIMAGE: join(appImageDir, 'BotArk.AppImage') },
      exePath: join(exeDir, 'BotArk.exe')
    }))).toEqual({ source: 'portable', dir: join(exeDir, 'BotArkData') })
  })
})
