# R2 — Questionnaire Correctness & Answer Persistence

## Root causes
- Flow engine conflated the answered step with the next step, causing `mapsTo` to be read from the wrong step.
- Final answers and customer mappings could be skipped or mis-attributed.
- Widget set conversation status to `CLOSED` on completion, conflating questionnaire completion with conversation closure.
- Free-text answers to an active step were routed as AI questions.
- Invalid answers could be persisted/advance the flow.

## Files changed
- `src/server/flow.ts`: `FlowAdvanceResult` with `answeredStep`/`nextStep`/`completed`; keeps `step` alias.
- `src/app/api/widget/message/route.ts`: authoritative step validation, mapping from answered step, final-answer persistence, idempotency, invalid-answer handling, completion keeps BOT ownership.
- `src/hooks/chatbot/use-chatbot.ts`: FLOW_ANSWER routes through `sendMessage`; completion keeps `BOT`; attaches options; `currentStepKey` exposed.
- `src/components/chatbot/index.tsx`: free-text routes to `sendMessage` when a step is active.

## Final request/response contract
- `FLOW_ANSWER`: `{ kind, stepKey (non-empty), answer, idempotencyKey? }`.
- `QUESTION`: `{ kind, content }`.
- Response: `{ ok, flowCompleted, currentStep: {key,question,type,required,options} | null, savedAnswer, room:{status}, messages, actions? }`.

## Flow advancement
- Server derives current step from `room.currentStepKey`.
- Valid answer advances to next configured step (with branching via `nextStepKey`).
- Optional steps skipped only when no answer.
- Required steps cannot be skipped.
- Final step sets `flowCompletedAt` and `currentStepKey = null`.

## Answer mapping
- `mapsTo` is read from `answeredStep`, never the next step.
- Mapping applied in the same transaction as answer persistence.

## Final-answer persistence
- Final answer persisted with its step's prompt.
- Customer fields updated per `mapsTo`.
- `flowCompletedAt` set only after successful persistence.
- Status remains `BOT`.

## Widget behavior
- Active step free-text sends `FLOW_ANSWER`.
- Options render from `currentStep.options`.
- Completion shows chat-ended actions but composer remains available.
- AI questions possible after completion.

## Idempotency/concurrency
- Existing `(roomId, stepKey)` unique constraint prevents duplicate responses.
- Idempotent retry returns saved state without re-advancing or duplicate messages.

## Tests
- Flow engine, API, widget covered by existing + updated tests.
- PostgreSQL integration for questionnaire lifecycle (existing suite updated).

## Verification
- `npm run typecheck`: exit 0
- `npm run lint`: exit 0 (9 warnings)
- `npm run test`: 191 passed
- `npm run test:postgres`: 48 passed
- `npm run build`: exit 0

## Remaining limitations
- Concurrent duplicate submission locking relies on the unique constraint + transaction; a DB-level advisory lock is not used.
- Flow config changes mid-conversation may invalidate step keys (returns STALE_SUBMISSION).
- Options for reloaded sessions are derived from config by currentStepKey where available.

Stop after R2.
