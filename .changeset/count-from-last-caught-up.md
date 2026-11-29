---
'@ericchernuka/usher-core': patch
---

Escalation no longer counts from before the running app last saw its own build served. A build that is rolled forward again after a rollback, or deployed long after it was built, used to make every open app prompt or turn urgent at once because its build time was already old. An app that recently saw its own build served now starts passive and escalates from when it last caught up. Prompt dismissals keep applying as before, so attention is never louder than it was. An app that never saw its own build served, such as one loaded from cached HTML, can still be urgent at once.
