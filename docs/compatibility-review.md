# 0.2.0 verification

This version uses one prompt and one split engine. Slash commands, Handlebars,
preset CRUD, language controls/macros, ST regex integration, rule inference and
source-change comparison/retry/cancellation paths have been removed. Earlier
0.1.x behavior is historical and is not the current contract.

A small tag scanner preserves complete `<tag>...</tag>` blocks and their content,
including nested blocks and quoted attributes. It does not attempt to protect
arbitrary user patterns, fenced code or macro expressions. Stream parts are fixed
once submitted; finalization uses the stream snapshot even if saved `mes` changes.
Explicit stop and chat/message/swipe identity checks are retained.

The selected old preset and language are migrated into an ordinary prompt, with
only `{{prompt}}` and `{{previous_source}}` evaluated for future requests. Existing
custom advanced expressions are literal text and should be simplified by the user.
The runtime has no npm dependencies; production JS decreased from 225,562 bytes
(0.1.3) to 78,649 bytes, about 65% smaller.

Validation: 63 regression tests, TypeScript checking and production build passed.
Coverage includes prompt migration, literal substitution, nested/incomplete tags,
context controls, fixed source snapshots, no automatic failure retry, cancellation
of owned work on explicit stop/disable and chat/swipe changes, and single-engine
manual/automatic sent-user-message translation.

Real-host verification passed on SillyTavern 1.19.1 (release commit 82b64a4),
with stream fade-in both enabled and disabled. Desktop and mobile touch viewport
checks covered translation during generation, out-of-order chunk completion,
protected tag blocks, final visible DOM and swipe persistence, ignoring a saved
source edit after the stream, a short manual translation through the same engine,
settings restoration and enable/disable cleanup. Each run completed eight checks
with no browser errors, using a local mock OpenAI server.

Actual Android/Termux devices, paid model providers and every third-party extension
combination have not been tested. Real-host checks are in `test/real-host.mjs` and
use an isolated SillyTavern instance and a local mock OpenAI server.
