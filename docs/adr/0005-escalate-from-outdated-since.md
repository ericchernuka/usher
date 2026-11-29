# Escalate from when the tab became outdated

## Context

Escalation used to count build age: the time since the running build was made. That measures the wrong thing. A tab opened one minute ago on a six-day-old build went straight to urgent when the next deploy was seen. A team that deploys once a day supersedes a build when it is about 24 hours old, so every open tab skipped passive and prompt and showed a notice that cannot be dismissed, every morning. Teams that deploy weekly got the same on every deploy.

The reason for urgency is how far behind the tab is. The backend has to keep working for old clients, and that window opens when a newer build ships, not when the old one was built.

Anchoring to the latest build's build time fails the other way. Each deploy would restart the count, so a team that deploys every few minutes would never escalate.

## Decision

A tab is outdated since the build time of the first build it saw supersede its running build. That time is never earlier than the running build's own build time, never earlier than the last response that served the running build, and never later than when the tab first saw the superseding build. The store keeps it as an observed fact, like sticky urgency. Later deploys do not move it. A response whose version matches the running build clears it, so the count starts over if the tab falls behind again.

`promptAfter` and `urgentAfter` are measured from that time, on the server's clock.

## Consequences

- Deploy frequency does not change the user's experience. Once a week or a hundred times a day, a tab prompts after 12 hours behind and turns urgent after 24.
- A tab that loads an already superseded build, for example from cached HTML, is as outdated as that build is, and can be urgent at once. That is correct: it runs code the backend stopped expecting long ago.
- The estimate errs on the quiet side when builds are deployed soon after they are made. A tab that was caught up, then hidden or asleep across several deploys, first sees the newest build and counts from its build time, though it fell behind earlier. Counting from the last time the tab was known to be caught up would err on the loud side: a laptop that slept overnight would be prompted minutes after a deploy. Never nagging is the product's rule, so quiet wins.
- A build can be served long after it was made. Pages and Workers serve a stored deployment again on a rollback or roll forward, with its original `version.json`, and a team can build once and deploy later. Counting from that build time alone would make a tab that was caught up minutes ago prompt or turn urgent at once, and after a rollback it would do so in nearly every tab. The last response that served the running build bounds it: the tab cannot have fallen behind before then. That time comes from a version check response, not from an evaluation, so a tab holding old build facts is not treated as freshly caught up.
- The bound helps only tabs that saw their own build served shortly before the deploy. A tab hidden or asleep for longer than the thresholds counts from the later of the build time and its last matching response, so it can still be urgent at once after a late deploy, as it was before the bound.
- Any response that serves the running build restarts the count from that response, not only a rollback. During a split between two versions, a tab that sometimes gets its own build back stays passive. That is acceptable, because its build is still being served, but it is one more reason to deploy one version at a time.
- The upper bound, the response that first served the newer build, covers a response that served the running build before the server clock was known, when a skewed local clock could put that time in the future. If the newer build also arrives before any Date header, both times are on the local clock, and a fast local clock delays escalation by the skew. That needs a version URL that sends Date on some responses and not others, and it errs quiet, so it is accepted.
- A prompt dismissal still applies from the prompt start the build time alone gives. A prompt dismissed before a rollback therefore stays dismissed when the same build returns, and the bound only ever makes attention quieter. The cost is that an earlier dismissal can quiet a prompt the bound delayed before any tab shows it, the same state the build-time rule reached at once.
- The time lives in memory only. A reload starts on a new build, so there is nothing to persist.
- The glossary term "build age" is retired in favour of "outdated since" and "time outdated".
