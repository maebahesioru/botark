import { desktopCopy } from '@/lib/desktopCopy'
import type { CollabRoom } from './model'

export const COORDINATOR_ROOM_SUFFIX = ' · 管理员调度'

/** Localize the auto-generated coordinator-room suffix for display. */
export function roomDisplayTitle(room: Pick<CollabRoom, 'title' | 'coordinatorId'>): string {
  if (!room.coordinatorId || !room.title.endsWith(COORDINATOR_ROOM_SUFFIX)) return room.title
  return room.title.slice(0, -COORDINATOR_ROOM_SUFFIX.length) + desktopCopy(COORDINATOR_ROOM_SUFFIX, ' · Admin-managed')
}
