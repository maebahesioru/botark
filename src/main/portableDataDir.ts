import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const CLI_FLAG = '--user-data-dir'
const PORTABLE_DATA_DIRNAME = 'BotArkData'
const PORTABLE_MARKER = '.botark-portable'

export interface UserDataDirContext {
  argv: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  platform: string
  execPath: string
  exePath: string
  appDataPath: string
  defaultUserDataPath: string
}

export type UserDataDirResolution =
  | { source: 'cli' | 'portable' | 'legacy' | 'default'; dir: string; warning?: undefined }
  | { source: 'fallback'; dir: string; warning: string }

function unquote(value: string): string {
  const trimmed = value.trim()
  const first = trimmed[0]
  if (trimmed.length >= 2 && (first === '"' || first === "'") && trimmed.endsWith(first)) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function findCliUserDataDir(argv: readonly string[]): string | null {
  let found: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg.startsWith(`${CLI_FLAG}=`)) {
      const value = unquote(arg.slice(CLI_FLAG.length + 1))
      if (value) found = value
    } else if (arg === CLI_FLAG) {
      const next = argv[i + 1]
      if (next && !next.startsWith('--')) {
        const value = unquote(next)
        if (value) found = value
        i++
      }
    }
  }
  return found ? resolve(found) : null
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function macAppParentDir(execPath: string): string | null {
  const macosDir = dirname(execPath)
  if (basename(macosDir) !== 'MacOS') return null
  const contentsDir = dirname(macosDir)
  if (basename(contentsDir) !== 'Contents') return null
  const bundleDir = dirname(contentsDir)
  const bundleName = basename(bundleDir)
  if (!bundleName.endsWith('.app') || bundleName.length <= '.app'.length) return null
  return dirname(bundleDir)
}

function findPortableCandidate(context: UserDataDirContext): string | null {
  // electron-builder's Windows portable launcher unpacks into %TEMP% and sets
  // PORTABLE_EXECUTABLE_DIR to the folder that holds the original .exe.
  const portableExeDir = context.env['PORTABLE_EXECUTABLE_DIR']?.trim()
  if (portableExeDir) return join(resolve(portableExeDir), PORTABLE_DATA_DIRNAME)

  // Linux AppImage mounts its squashfs payload under /tmp/.mount_... and sets
  // APPIMAGE to the absolute path of the original .AppImage file.
  const appImagePath = context.platform === 'linux' ? context.env['APPIMAGE']?.trim() : undefined
  const anchorDir = context.platform === 'darwin'
    ? macAppParentDir(context.execPath)
    : appImagePath
      ? dirname(resolve(appImagePath))
      : context.exePath
        ? dirname(context.exePath)
        : null
  if (!anchorDir) return null

  const dataDir = join(anchorDir, PORTABLE_DATA_DIRNAME)
  if (isDirectory(dataDir) || existsSync(join(anchorDir, PORTABLE_MARKER))) {
    return dataDir
  }
  return null
}

function ensureWritableDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
  if (!isDirectory(dir)) {
    throw new Error('not a directory')
  }
  // Windows ignores directory read-only attributes in accessSync, so probe an
  // actual file create + delete to prove stores can persist here.
  const probe = join(dir, `.botark-write-probe-${process.pid}-${Date.now()}`)
  let fd: number | undefined
  try {
    fd = openSync(probe, 'wx', 0o600)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    try {
      unlinkSync(probe)
    } catch {
      /* ignore */
    }
  }
}

function resolveLegacyUserDataDir(appDataPath: string): string | null {
  try {
    const newUserData = join(appDataPath, 'botark')
    const legacyUserData = join(appDataPath, 'bothub')
    const legacyHasData =
      existsSync(join(legacyUserData, 'Partitions')) ||
      existsSync(join(legacyUserData, 'grok-sand-tokens.json'))
    const newHasData =
      existsSync(join(newUserData, 'Partitions')) ||
      existsSync(join(newUserData, 'grok-sand-tokens.json')) ||
      existsSync(join(newUserData, 'cue-tokens.json'))
    if (existsSync(legacyUserData) && (legacyHasData || !existsSync(newUserData)) && !newHasData) {
      return legacyUserData
    }
  } catch {
    /* ignore */
  }
  return null
}

export function resolveUserDataDir(context: UserDataDirContext): UserDataDirResolution {
  const cliDir = findCliUserDataDir(context.argv)
  if (cliDir) return { source: 'cli', dir: cliDir }

  let portableCandidate: string | null = null
  try {
    portableCandidate = findPortableCandidate(context)
    if (portableCandidate) {
      ensureWritableDir(portableCandidate)
      return { source: 'portable', dir: portableCandidate }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const target = portableCandidate ?? context.defaultUserDataPath
    return {
      source: 'fallback',
      dir: context.defaultUserDataPath,
      warning: `[bothub] portable data directory "${target}" is not writable (${reason}); using "${context.defaultUserDataPath}"`
    }
  }

  const legacyDir = resolveLegacyUserDataDir(context.appDataPath)
  if (legacyDir) return { source: 'legacy', dir: legacyDir }
  return { source: 'default', dir: context.defaultUserDataPath }
}
