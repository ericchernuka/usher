import type { Attention } from '../src/types'
import { server } from './mocks/node'
import { serveBuild } from './mocks/overrides'
import {
  DAY,
  HOUR,
  MINUTE,
  describe,
  expect,
  newer,
  running,
  test,
  type StoreOptions,
} from './fixtures'

describe('escalating as the running build ages', () => {
  test.for<{
    name: string
    options: StoreOptions
    hours: number
    attention: Attention
  }>([
    {
      name: 'the prompt level is off',
      options: { promptAfter: false },
      hours: 23,
      attention: 'passive',
    },
    {
      name: 'the prompt level is off',
      options: { promptAfter: false },
      hours: 24,
      attention: 'urgent',
    },
    {
      name: 'the urgent level is off',
      options: { urgentAfter: false },
      hours: 48,
      attention: 'prompt',
    },
    {
      name: 'both levels are off',
      options: { promptAfter: false, urgentAfter: false },
      hours: 48,
      attention: 'passive',
    },
  ])(
    'given $name, then a $hours h old build is $attention',
    async ({ options, hours, attention }, { app, tab }) => {
      server.use(serveBuild(newer))
      const store = app.create({ pollInterval: HOUR, ...options })
      app.subscribe(store)
      await tab.waitForResponse()

      await tab.runFor(Date.parse(running.buildTime) + hours * HOUR - tab.now())

      expect(store.state.get().attention).toBe(attention)
    },
  )

  test('given a backward clock change and a failed focus check, then urgency still starts on time', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-12T14:58:00Z')
    server.use(serveBuild(newer, { date: new Date(tab.now()) }))
    const store = app.create()
    app.subscribe(store)
    await tab.waitForResponse()
    expect(store.state.get().attention).toBe('prompt')

    await tab.runFor(MINUTE)
    tab.setSystemTime(tab.now() - HOUR)
    tab.setOnline(false)
    tab.focus()
    await tab.waitForResponse()
    await tab.runFor(MINUTE)

    expect(store.state.get()).toMatchObject({
      attention: 'urgent',
      reason: 'outdated',
    })
  })

  test('given a deploy and every later check fails, then the tab still escalates on time', async ({
    app,
    tab,
  }) => {
    server.use(serveBuild(newer))
    const store = app.create()
    app.subscribe(store)
    await tab.waitForResponse()
    expect(store.state.get().attention).toBe('passive')

    tab.setOnline(false)
    await tab.runFor(11 * HOUR)

    expect(store.state.get()).toMatchObject({
      attention: 'prompt',
      reason: 'outdated',
    })

    await tab.runFor(12 * HOUR)

    expect(store.state.get()).toMatchObject({
      attention: 'urgent',
      reason: 'outdated',
    })
  })
})

test('given time passed while hidden, then visibility evaluates age even if the next check fails', async ({
  app,
  tab,
}) => {
  server.use(serveBuild(newer))
  const store = app.create()
  app.subscribe(store)
  await tab.waitForResponse()
  tab.setVisibility('hidden')
  expect(tab.pendingTimers()).toBe(0)
  await tab.runFor(24 * HOUR)
  tab.setOnline(false)
  tab.setVisibility('visible')
  await tab.waitForResponse()
  expect(store.state.get().attention).toBe('urgent')
})

test('given time passed while unsubscribed, then subscribing evaluates age before a failed check', async ({
  app,
  tab,
}) => {
  server.use(serveBuild(newer))
  const store = app.create()
  const stop = app.subscribe(store)
  await tab.waitForResponse()
  stop()
  await tab.runFor(24 * HOUR)
  tab.setOnline(false)
  app.subscribe(store)
  expect(store.state.get().attention).toBe('urgent')
})

test('given thresholds longer than a browser timer can hold, then the tab still escalates on time', async ({
  app,
  tab,
}) => {
  server.use(serveBuild(newer))

  const store = app.create({
    pollInterval: 40 * DAY,
    promptAfter: 30 * DAY,
    urgentAfter: false,
  })

  app.subscribe(store)
  await tab.waitForResponse()

  await tab.runFor(29 * DAY)
  expect(store.state.get().attention).toBe('passive')

  await tab.runFor(DAY)
  expect(store.state.get().attention).toBe('prompt')
})

const deployedAt = (time: string, version = 'bbb') => ({
  ...newer,
  version,
  buildTime: time,
})

describe('counting from when the tab became outdated', () => {
  test('given a fresh tab on a build made days ago, when the next deploy lands, then it starts passive and escalates from that deploy', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(deployedAt('2026-11-17T09:00:00.000Z')))
    const store = app.create()
    app.subscribe(store)
    await tab.waitForResponse()
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(12 * HOUR - MINUTE)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(MINUTE)
    expect(store.state.get().attention).toBe('prompt')

    await tab.runFor(12 * HOUR)
    expect(store.state.get().attention).toBe('urgent')
  })

  test('given deploys that keep landing, then the tab still escalates, counting from the first deploy it saw', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(deployedAt('2026-11-17T09:00:00.000Z', 'first')))
    const store = app.create({ pollInterval: HOUR })
    app.subscribe(store)
    await tab.runFor(4 * HOUR)

    server.use(serveBuild(deployedAt('2026-11-17T13:00:00.000Z', 'second')))
    await tab.runFor(4 * HOUR)

    server.use(serveBuild(deployedAt('2026-11-17T17:00:00.000Z', 'third')))
    await tab.runFor(3 * HOUR)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(HOUR)

    expect(store.state.get()).toMatchObject({
      attention: 'prompt',
      latest: { version: 'third' },
    })
  })

  test('given the tab caught up again after a rollback to its build, when a later deploy lands, then the count starts over', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(deployedAt('2026-11-17T09:00:00.000Z')))
    const store = app.create({ pollInterval: HOUR })
    app.subscribe(store)
    await tab.runFor(11 * HOUR)

    server.use(serveBuild(running))
    await tab.runFor(HOUR)
    expect(store.state.get().reason).toBe('caught-up')

    server.use(serveBuild(deployedAt('2026-11-17T21:00:00.000Z', 'ccc')))
    await tab.runFor(HOUR)

    expect(store.state.get().attention).toBe('passive')
  })

  test("given a rollback to the tab's build, when the rolled-back build is promoted again a day after it was built, then the count starts from when the tab was last caught up", async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    const rolledBack = deployedAt('2026-11-17T09:00:00.000Z')
    server.use(serveBuild(rolledBack))
    const store = app.create({ pollInterval: HOUR })
    app.subscribe(store)
    await tab.runFor(13 * HOUR)
    expect(store.state.get().attention).toBe('prompt')

    server.use(serveBuild(running))
    await tab.runFor(12 * HOUR)
    expect(store.state.get().reason).toBe('caught-up')

    server.use(serveBuild(rolledBack))
    await app.poll()
    expect(store.state.get()).toMatchObject({
      attention: 'passive',
      reason: 'outdated',
    })

    await tab.runFor(12 * HOUR - 2 * MINUTE)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(MINUTE)
    expect(store.state.get().attention).toBe('prompt')
  })

  test("given a build deployed a day after it was made, then it starts passive and prompts 12 hours after the last response that served the tab's build", async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(running))
    const store = app.create({ pollInterval: DAY })
    app.subscribe(store)
    await tab.waitForResponse()
    await tab.runFor(3 * HOUR)
    await app.poll()

    server.use(serveBuild(deployedAt('2026-11-16T12:00:00.000Z')))
    await app.poll()
    expect(store.state.get()).toMatchObject({
      attention: 'passive',
      reason: 'outdated',
    })

    await tab.runFor(12 * HOUR - 2 * MINUTE)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(MINUTE)
    expect(store.state.get().attention).toBe('prompt')
  })

  test('given a prompt dismissed before a rollback, when the rolled-back build returns, then the dismissal still quiets its prompt', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    const rolledBack = deployedAt('2026-11-17T09:00:00.000Z')
    server.use(serveBuild(rolledBack))
    const store = app.create({ pollInterval: HOUR, urgentAfter: false })
    app.subscribe(store)
    await tab.runFor(13 * HOUR)
    expect(store.state.dismiss()).toBe(true)

    server.use(serveBuild(running))
    await tab.runFor(HOUR)
    expect(store.state.get().reason).toBe('caught-up')

    server.use(serveBuild(rolledBack))
    await tab.runFor(HOUR)
    expect(store.state.get()).toMatchObject({
      attention: 'passive',
      reason: 'outdated',
    })

    await tab.runFor(13 * HOUR)
    expect(store.state.get()).toMatchObject({
      attention: 'passive',
      reason: 'dismissed',
    })
  })

  test('given the tab caught up before the server clock was known, when a fast local clock is corrected, then the count starts no later than the newer build was seen', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-18T15:00:00Z')
    server.use(serveBuild(running, { date: null }))
    const store = app.create({ pollInterval: DAY })
    app.subscribe(store)
    await tab.waitForResponse()

    server.use(
      serveBuild(deployedAt('2026-11-17T08:00:00.000Z'), {
        skewMs: -30 * HOUR,
      }),
    )
    await app.poll()
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(12 * HOUR - MINUTE)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(MINUTE)
    expect(store.state.get().attention).toBe('prompt')
  })

  test('given a slow local clock, when the server clock corrects it, then the last caught-up time is on the server clock', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-16T03:00:00Z')
    server.use(serveBuild(running, { skewMs: 30 * HOUR }))
    const store = app.create({ pollInterval: DAY })
    app.subscribe(store)
    await tab.waitForResponse()

    server.use(
      serveBuild(deployedAt('2026-11-16T09:00:00.000Z'), {
        skewMs: 30 * HOUR,
      }),
    )
    await app.poll()

    expect(store.state.get()).toMatchObject({
      attention: 'passive',
      reason: 'outdated',
    })
  })

  test('given one response that serves the running build again mid-escalation, then the count starts over from that response', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    const newerBuild = deployedAt('2026-11-17T09:00:00.000Z')
    server.use(serveBuild(newerBuild))
    const store = app.create({ pollInterval: DAY })
    app.subscribe(store)
    await tab.waitForResponse()
    await tab.runFor(23 * HOUR)
    expect(store.state.get().attention).toBe('prompt')

    server.use(serveBuild(running))
    await app.poll()
    server.use(serveBuild(newerBuild))
    await app.poll()
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(12 * HOUR - 2 * MINUTE)
    expect(store.state.get().attention).toBe('passive')

    await tab.runFor(MINUTE)
    expect(store.state.get().attention).toBe('prompt')
  })

  test("given the app stopped listening after catching up, when it resubscribes long after a deploy, then it counts from the deploy's build time", async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(running))
    const store = app.create()
    const stop = app.subscribe(store)
    await tab.waitForResponse()
    stop()

    server.use(serveBuild(deployedAt('2026-11-17T10:00:00.000Z')))
    await tab.advance(30 * HOUR)
    app.subscribe(store)
    await tab.waitForResponse()

    expect(store.state.get()).toMatchObject({
      attention: 'urgent',
      reason: 'outdated',
    })
  })

  test('given a tab hidden across a deploy, when it shows again, then the time it last caught up does not move to when it woke', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(running))
    const store = app.create()
    app.subscribe(store)
    await tab.waitForResponse()
    tab.setVisibility('hidden')

    server.use(serveBuild(deployedAt('2026-11-17T10:00:00.000Z')))
    await tab.runFor(30 * HOUR)
    tab.setVisibility('visible')
    await tab.waitForResponse()

    expect(store.state.get()).toMatchObject({
      attention: 'urgent',
      reason: 'outdated',
    })
  })

  test('given a tab that loads a build superseded long ago, then it is urgent at once', async ({
    app,
    tab,
  }) => {
    tab.setSystemTime('2026-11-17T09:00:00Z')
    server.use(serveBuild(deployedAt('2026-11-15T09:00:00.000Z')))
    const store = app.create()
    app.subscribe(store)
    await tab.waitForResponse()

    expect(store.state.get()).toMatchObject({
      attention: 'urgent',
      reason: 'outdated',
    })
  })
})
