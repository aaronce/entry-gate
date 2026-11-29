# entry-gate — agent instructions

Entry-premium indicator service. Read `README.md` (usage) and `docs/design.md` (spec) before changing behaviour.

## Rules

1. **No look-ahead.** Anchors come only from completed bars strictly before the judged price's session (`docs/design.md` §3).
   `replay.test.ts` "no look-ahead" must keep passing.
2. **Monotone score.** Every component must stay non-decreasing in price; `fairCeiling` bisects on that. Any new component
   needs a monotonicity test like `premium.test.ts`'s first case.
3. **Version every parameter change.** Changing weights, ramps, cut-offs or zone rules bumps `PARAMS_VERSION` in
   `src/premium.ts` (shadow lines are keyed by it, so old and new verdicts never mix).
4. **Data API only.** No trading client, no orders. This service advises; the caller acts.
5. **Shadow until §7 of the design is met.** Do not wire a verdict into any buy decision without that evidence and a human edit.
6. One scorer: replay, snapshot `history` and the shadow `report` all go through `replay.ts` `scoreDecision`. Do not fork it.
7. **Register variants first.** Add a row to `VARIANTS_TRIED` in `src/variants.ts` before replaying or shadow-logging
   any new variant (params or evaluation). Never remove a row: the promotion hurdle counts them. Never tune anything on
   data dated `TEST_FROM` or later.
8. **Context is descriptive.** Nothing in `src/context.ts` or `src/extras.ts` may feed the score, the verdict or the entry zone.

## Commands

```bash
pnpm test        # vitest
pnpm typecheck   # tsc --noEmit
node src/cli.ts snapshot NVDA --history
```

Log changes in `docs/CHANGELOG.md` (`- YYYY-MM-DD — what changed`).
