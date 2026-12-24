---
'@ericchernuka/usher-core': patch
'@ericchernuka/usher-plugin': patch
---

Internal cleanup with no change in behaviour. A few functions that returned the result of a call returning nothing now make the call and return on their own line, so the code passes stricter return checks.
