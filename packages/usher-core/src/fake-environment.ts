import type { Environment, StorageChange } from './environment'

function turn() {
  if (!('MessageChannel' in globalThis)) {
    return new Promise<void>(resolve => setTimeout(resolve, 0))
  }

  return new Promise<void>(resolve => {
    const channel = new MessageChannel()

    channel.port1.addEventListener(
      'message',
      () => {
        channel.port1.close()
        resolve()
      },
      { once: true },
    )

    channel.port1.start()
    channel.port2.postMessage(undefined)
  })
}

async function turns(count: number) {
  for (let index = 0; index < count; index++) {
    await turn()
  }
}

class MemoryStorage {
  readonly #items = new Map<string, string>()
  getItem(key: string) {
    return this.#items.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value)
  }
  clear() {
    this.#items.clear()
  }
}

function listeners<Event extends unknown[]>() {
  const all = new Set<(...args: Event) => void>()

  return {
    add: (listener: (...args: Event) => void) => {
      all.add(listener)

      return () => void all.delete(listener)
    },
    /** Like the DOM: a listener removed during the dispatch is not called. */
    emit(...args: Event) {
      for (const listener of Array.from(all)) {
        if (all.has(listener)) {
          listener(...args)
        }
      }
    },
  }
}

function trackResponses(inner: () => Environment['fetch']) {
  const pending = new Set<symbol>()

  const fetch: Environment['fetch'] = async (input, init) => {
    const token = Symbol()
    const signal = init?.signal

    const finish = () => {
      pending.delete(token)
      signal?.removeEventListener('abort', finish)
    }

    pending.add(token)
    signal?.addEventListener('abort', finish, { once: true })

    try {
      const response = await inner()(input, init)

      if (response.ok) {
        const json = response.json.bind(response)
        response.json = () => json().finally(finish)
      } else {
        finish()
      }

      return response
    } catch (error) {
      finish()

      throw error
    }
  }

  return { fetch, pending }
}

/** setTimeout stores its delay in a signed 32-bit integer; a longer one overflows. */
const MAX_BROWSER_TIMER_MS = 2 ** 31 - 1

const MAX_TIMERS_PER_ADVANCE = 20_000

export interface FakeEnvironmentOptions {
  fetch?: Environment['fetch']
}

export function createFakeEnvironment(options: FakeEnvironmentOptions = {}) {
  let wall = Date.parse('2026-11-11T16:00:00Z')
  let monotonic = 0
  const page = { visible: true, online: true }
  let reloads = 0
  let lastTimer = 0
  let storageBlocked = false
  const timers = new Map<number, { due: number; callback: () => void }>()

  const storage: Pick<Storage, 'getItem' | 'setItem' | 'clear'> =
    new MemoryStorage()

  const visibility = listeners<[]>()
  const focus = listeners<[]>()
  const storageChanges = listeners<[StorageChange]>()
  const responses = trackResponses(() => options.fetch ?? globalThis.fetch)

  const env: Environment = {
    wallNow: () => wall,
    monotonicNow: () => monotonic,
    startTimer(callback, ms) {
      if (ms > MAX_BROWSER_TIMER_MS) {
        throw new Error(
          `A browser would fire a ${ms} ms timer at once; clamp it to ${MAX_BROWSER_TIMER_MS}`,
        )
      }

      const id = ++lastTimer
      timers.set(id, { due: monotonic + ms, callback })

      return () => void timers.delete(id)
    },
    fetch: (url, init) =>
      page.online
        ? responses.fetch(url, init)
        : Promise.reject(new TypeError('Failed to fetch')),
    get storage() {
      if (storageBlocked) {
        throw new DOMException('Storage is blocked', 'SecurityError')
      }

      return storage
    },
    baseUrl: () => 'https://app.test/now',
    isVisible: () => page.visible,
    isOnline: () => page.online,
    onVisibilityChange: visibility.add,
    onFocus: focus.add,
    onStorageChange: storageChanges.add,
    reload: () => {
      reloads++
    },
  }

  const moveTo = (time: number) => {
    wall += time - monotonic
    monotonic = time
  }

  function nextTimer(until: number) {
    let next: [number, { due: number; callback: () => void }] | undefined

    for (const entry of timers) {
      if (entry[1].due <= until && (!next || entry[1].due < next[1].due)) {
        next = entry
      }
    }

    return next
  }

  async function advance(ms: number) {
    const end = monotonic + ms

    let fired = 0

    for (let next = nextTimer(end); next; next = nextTimer(end)) {
      const [id, timer] = next
      timers.delete(id)

      if (++fired > MAX_TIMERS_PER_ADVANCE) {
        throw new Error(
          `More than ${MAX_TIMERS_PER_ADVANCE} timers fired in one advance; something reschedules itself in a loop`,
        )
      }

      moveTo(Math.max(monotonic, timer.due))
      timer.callback()
      await turns(2)
    }

    moveTo(end)
  }

  async function flush() {
    await advance(0)
    await turns(3)
  }

  async function waitForResponse() {
    const deadline = Date.now() + 1_000
    await flush()

    while (responses.pending.size > 0) {
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for ${responses.pending.size} response(s) to finish`,
        )
      }

      await new Promise<void>(resolve => setTimeout(resolve, 1))
      await flush()
    }
  }

  async function runFor(ms: number) {
    const end = monotonic + ms

    for (;;) {
      const due = Math.min(...Array.from(timers.values(), timer => timer.due))
      await advance(Math.max(0, Math.min(due, end) - monotonic))
      await waitForResponse()

      if (monotonic >= end) {
        return
      }
    }
  }

  return {
    env,
    storage,
    now: () => wall,
    setSystemTime(time: string | number) {
      wall = new Date(time).getTime()
    },
    advance,
    flush,
    waitForResponse,
    runFor,
    pendingTimers: () => timers.size,
    get reloads() {
      return reloads
    },
    blockStorage() {
      storageBlocked = true
    },
    focus: () => focus.emit(),
    setVisibility(state: 'visible' | 'hidden') {
      page.visible = state === 'visible'
      visibility.emit()
    },
    setVisibilitySilently(state: 'visible' | 'hidden') {
      page.visible = state === 'visible'
    },
    setOnline(online: boolean) {
      page.online = online
    },
    otherTabSets(key: string, value: string) {
      storage.setItem(key, value)
      storageChanges.emit({ key, newValue: value })
    },
    otherTabClears() {
      storage.clear()
      storageChanges.emit({ key: null, newValue: null })
    },
  }
}

export type FakeEnvironment = ReturnType<typeof createFakeEnvironment>
