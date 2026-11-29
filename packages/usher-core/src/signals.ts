import {
  isForcedUpdate,
  isRollback,
  isSuperseded,
  supersededAt,
  type Builds,
} from './build-facts'
import { resolveEscalation, type EscalationOptions } from './options'

export type Claim =
  | { attention: 'passive' | 'prompt' | 'urgent'; reason: 'outdated' }
  | { attention: 'urgent'; reason: 'rollback' | 'forced' }

export interface Asked {
  claim: Claim
  dismissableFrom?: number | undefined
  changesAt?: number | undefined
}

export interface Moment extends Builds {
  /** Server time of the response that last served `latest` */
  servedAt: number
  now: number
}

/**
 * A reason to refresh. `ask` runs at every evaluation, sometimes more than
 * once for the same builds, and updates what the signal remembers before
 * it claims
 */
export interface Signal {
  ask: (moment: Moment) => Asked | undefined
}

const after = (start: number, duration: number | undefined) =>
  duration === undefined ? undefined : start + duration

export function escalation(options: EscalationOptions): Signal {
  const { promptAfter, urgentAfter } = resolveEscalation(options)
  let outdated: { since: number; sinceBuildTime: number } | undefined
  let lastCaughtUpAt = -Infinity

  return {
    ask(moment) {
      if (!isSuperseded(moment)) {
        outdated = undefined
        lastCaughtUpAt = moment.servedAt

        return undefined
      }

      // A build can be served long after it was built, so the app fell behind
      // no earlier than it last caught up and no later than it first saw the
      // newer build. Dismissal keeps the build-time start, so this bound only
      // ever lowers attention
      outdated ??= {
        since: Math.max(
          supersededAt(moment),
          Math.min(lastCaughtUpAt, moment.servedAt),
        ),
        sinceBuildTime: supersededAt(moment),
      }

      const { now } = moment
      const promptStart = after(outdated.since, promptAfter)
      const urgentStart = after(outdated.since, urgentAfter)

      if (urgentStart !== undefined && now >= urgentStart) {
        return { claim: { attention: 'urgent', reason: 'outdated' } }
      }

      if (promptStart === undefined || now < promptStart) {
        return {
          claim: { attention: 'passive', reason: 'outdated' },
          changesAt: promptStart ?? urgentStart,
        }
      }

      return {
        claim: { attention: 'prompt', reason: 'outdated' },
        dismissableFrom: after(outdated.sinceBuildTime, promptAfter),
        changesAt: urgentStart,
      }
    },
  }
}

export function stickyUrgency(): Signal {
  let reason: 'rollback' | 'forced' | undefined

  return {
    ask(moment) {
      if (isForcedUpdate(moment)) {
        reason = 'forced'
      } else if (isRollback(moment)) {
        reason = 'rollback'
      }

      if (reason === undefined) {
        return undefined
      }

      return { claim: { attention: 'urgent', reason } }
    },
  }
}
