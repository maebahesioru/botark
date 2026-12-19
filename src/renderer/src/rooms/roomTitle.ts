import { desktopCopy } from '@/lib/desktopCopy'

const COORDINATOR_SUFFIX = ' · 管理员调度'

/** Localize the auto-generated coordinator-room suffix for display. */
export function roomDisplayTitle(title: string): string {
  if (!title.endsWith(COORDINATOR_SUFFIX)) return title
  return title.slice(0, -COORDINATOR_SUFFIX.length) + desktopCopy(COORDINATOR_SUFFIX, ' · Admin-managed')
}
