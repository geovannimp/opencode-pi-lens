/**
 * Per-session turn-end worklist.
 *
 * pi-lens's turn-end state is populated by successful analyses. The bridge
 * tracks the same fact so it can tell the difference between "no covered edit"
 * and "an edit whose registration failed", and so a failure is surfaced
 * instead of being promised as a later re-check.
 */

const MAX_SESSIONS = 200
const MAX_FILES_PER_SESSION = 500

export interface RegistrationTracker {
  readonly registered: (sessionID: string, file: string) => void
  readonly pending: (sessionID: string, file: string) => void
  readonly unregistered: (sessionID: string, file: string) => void
  readonly isRegistered: (sessionID: string, file: string) => boolean
  readonly isPending: (sessionID: string, file: string) => boolean
  readonly pendingFor: (sessionID: string) => readonly string[]
  readonly hasWork: (sessionID: string) => boolean
  /** Returns unregistered paths once, then forgets them. */
  readonly drainUnregistered: (sessionID: string) => readonly string[]
  readonly clear: (sessionID: string) => void
}

export type Eviction = (sessionID: string, kind: "session" | "file", value: string) => void

export function createRegistrationTracker(onEvict?: Eviction): RegistrationTracker {
  const sessions = new Map<
    string,
    { registered: Set<string>; pending: Set<string>; unregistered: Set<string> }
  >()

  const stateOf = (sessionID: string) => {
    const existing = sessions.get(sessionID)
    if (existing !== undefined) {
      sessions.delete(sessionID)
      sessions.set(sessionID, existing)
      return existing
    }
    const created = {
      registered: new Set<string>(),
      pending: new Set<string>(),
      unregistered: new Set<string>(),
    }
    sessions.set(sessionID, created)
    while (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next()
      if (oldest.done) break
      sessions.delete(oldest.value)
      onEvict?.(oldest.value, "session", oldest.value)
    }
    return created
  }

  const trim = (sessionID: string, seen: Set<string>) => {
    while (seen.size > MAX_FILES_PER_SESSION) {
      const oldest = seen.values().next()
      if (oldest.done) break
      seen.delete(oldest.value)
      onEvict?.(sessionID, "file", oldest.value)
    }
  }

  return {
    registered(sessionID, file) {
      const state = stateOf(sessionID)
      state.pending.delete(file)
      state.unregistered.delete(file)
      state.registered.add(file)
      trim(sessionID, state.registered)
      trim(sessionID, state.pending)
      trim(sessionID, state.unregistered)
    },
    pending(sessionID, file) {
      const state = stateOf(sessionID)
      if (state.registered.has(file)) return
      state.pending.add(file)
      trim(sessionID, state.pending)
    },
    unregistered(sessionID, file) {
      const state = stateOf(sessionID)
      state.pending.delete(file)
      state.unregistered.add(file)
      trim(sessionID, state.unregistered)
    },
    isRegistered: (sessionID, file) => sessions.get(sessionID)?.registered.has(file) ?? false,
    isPending: (sessionID, file) => sessions.get(sessionID)?.pending.has(file) ?? false,
    pendingFor: (sessionID) => [...(sessions.get(sessionID)?.pending ?? [])],
    hasWork(sessionID) {
      const state = sessions.get(sessionID)
      return state !== undefined && (state.registered.size > 0 || state.pending.size > 0)
    },
    drainUnregistered(sessionID) {
      const state = sessions.get(sessionID)
      if (state === undefined || state.unregistered.size === 0) return []
      const drained = [...state.unregistered]
      state.unregistered.clear()
      return drained
    },
    clear(sessionID) {
      sessions.delete(sessionID)
    },
  }
}
