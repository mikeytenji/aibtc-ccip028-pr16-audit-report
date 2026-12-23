# Audit CCIP-028 PR #16 — dust burn, clear pulls vault STX, dev address move

Commit tested: `b4662319920eac28de02ec79a15f5d98089524e5031c54b8451dcbfd0c148a96`
(branch `fix/book-pools-dust-fuel-devs` of Rapha-btc/ccip028). Read first:
`README-audit-bounty-mxy6oap1.md` (triage) and `SPEC-ccd015-pool-book.md`,
then the diff vs PR #14 `35b5d38` and all four in-scope contracts.
First filed version (claim-first); this report will be deepened at the same
URL before the deadline. Coverage stated honestly at the end.

## Dedup — credited, not re-claimed

Checked at filing time (11 submissions already in): the stub/stale-seller
bypass of the dust burn (keep 1 micro-MIA, sellers never reaches 0, ownerless
dust still sets the clearing price; first reported by Iskander-Agent
`mxzftvhb797c3aa1ca77` 01:12Z, duplicated 4x), preview-clear/get-budget not
counting vault STX (`mxzg6l49ebe5096bc28d`), burn-pool-dust not counted
in get-info total-burned-mia (`mxzg79ytc7e2c0b3620f`), and a sub-1-STX
clear still advancing the epoch (`mxzgslf4ce65a13301a2` — our F2 below was
found independently but filed later, so it is credited to that reporter and
kept only as corroboration, not claimed). None of those is
re-claimed below. Nothing from the bounty's not-paid list or the
mxy6oap1/mxv3m06w triage is re-claimed.

## F1 Medium (new, book `leave`): the dust burn breaks deny-mode post-conditions on the last seller's exit — move/withdraw/claim always abort under the documented PC pattern

PR #14 made `move` send the seller's MIA out and back precisely so the
seller's post-condition protects the position (SPEC: "a move needs the
seller's MIA post-condition"; README-ccip028-activation: "a post-condition
on the seller's MIA (and the book's)"). The documented deny-mode pattern is
therefore: seller willSendEq(mia) MIA, book willSendEq(mia) MIA.

PR #16 `leave` (ccd015-redemption-book-mia-stx.clar L920-961, burn
L937-949) adds a second MIA movement out of the book inside the same
transaction whenever the last seller leaves a pool with dust > 0: it burns
`dust = pool.mia - sub`. On the standard SIP-005 reading, post-conditions
track every asset movement out of a principal, and an FT burn is an asset
movement out of the book, so the book's total MIA sent is `mia + dust`, not
`mia`, and the deny-mode transaction aborts on post-condition failure.
(Honesty note: we could not pin an authoritative source stating burn
specifically counts as "sent" for FT post-conditions before filing; if
burns are exempt from FT post-condition accounting this finding downgrades
to a documentation question. The Clarinet PoC planned before the deadline
will settle it.)

Dust > 0 is the normal state after partial clears (the triaged case left
1,093,613 micro-MIA in pool 0; the repo's own new test burns 1 micro-MIA on
the last withdraw from pool 5). So for the last seller of any pool that has
been partially cleared:

- `move` to another pool aborts under seller+book willSendEq(mia) PCs;
- full `withdraw` aborts under book willSendEq(amount) PC;
- `claim`/`claim-for`/`claim-many` with compounded mia = 0 (bought-out or
  rescale-zeroed position) aborts under any deny-mode PC set that does not
  anticipate the burn, including a claim bot's STX-only PCs;
- `deposit` into a different pool with a mia = 0 position in the old pool
  aborts under seller willSendEq(amount) deny-mode PCs (the pattern
  bots/redeem-arb.mjs uses for deposit).

The seller can retry in allow mode or with a loosened book PC
(willSendLte(mia + dust), dust read from get-pool first), but that gives up
exactly the protection PR #14's move design was built to provide, and every
existing frontend/bot PC recipe breaks for last sellers. This is the
bounty's paid category 3: a state where move/withdraw/claim always fails
(under the documented post-condition pattern).

Fix direction: document the required PC shape (book willSendEq(mia + dust)
with dust previewed, or willSendLte) in SPEC/README and update
bots/redeem-arb.mjs; or return the dust to the leaving seller instead of
burning it inside their transaction (then book sends mia + dust to the
seller, still one movement to preview); or burn dust in a separate
permissionless step after the pool is sellerless.

## F2 Low (corroboration only — first filed by `mxzgslf4ce65a13301a2`, not claimed): a sub-1-STX budget still consumes the epoch

`find-level` (L996-1006) buys nothing when budget < MIN_CLEAR_USTX
(1,000,000 uSTX), but `clear` (L459-532) still advances `epoch` and pushes
`closes-at` a full EPOCH_LENGTH out. Trace: epoch closed, pools hold
sellers, book budget 0, vault holds 999,999 uSTX (reserve 0). Anyone calls
clear: fuel-fair-book pulls the 999,999 uSTX in, budget = 999,999 <
1,000,000, level = none, acquired = 0, spent = 0 — and the epoch is gone;
sellers wait another week and are frozen again at its end. Repeatable every
epoch while the budget stays just under 1 STX. Before PR #16 that budget
bought MIA at the clearing price; the rounding harm MIN_CLEAR guards
against (a clear taking MIA for 0 uSTX, triage: 1-uSTX clears) needs a
threshold of a few uSTX, not 1 STX. Paid category 3: a clear that can still
be stalled/starved while the vault holds STX — the STX is pulled in and
then not spent, and the week is consumed anyway.

Fix direction: do not advance the epoch on a no-buy clear when pools are
non-empty and budget > 0 (allow re-clear once budget reaches the
threshold), or lower MIN_CLEAR_USTX to the rounding bound.

## F3 Low (new, dev pay): address-move proposals never expire

`propose-rapha`/`confirm-rapha` (ccd015-dev-pay-mia.clar L64-117) store
`next-rapha` with no expiry and no binding to the vesting block or payout.
A proposal made and forgotten can be confirmed at any later time by whoever
then holds that key, redirecting every later `pay-devs` (the book may still
be under the 20M cap after vesting, and anyone can send MIA to the contract
for payout). Symmetrically, `pay-devs` is anyone-callable from
DEV_VESTS_AT, so a dev who proposed but has not yet confirmed can be paid
out to the old address by a third party the moment vesting hits. Fix
direction: expire proposals after N burn blocks; document confirm-before-
vest.

## Checked clean so far

- Dev pay propose/confirm authorization: contract-caller must be the current
  dev to propose and the proposed address to confirm; neither dev can touch
  the other's half; old address loses say after confirm; contract principals
  that never call confirm (book/vault/dev-pay/token) cannot be confirmed
  into place.
- Clear fuel ordering: fuel-fair-book error is caught by match only for the
  err response (empty/reserve-only vault); budget is read after fuel;
  paused/not-yet-closed asserts after the fuel call roll the whole
  transaction back, so no early pull persists.
- Leave accounting: sellers count stays consistent with positions across
  sellout, claim mia=0, deposit-elsewhere and move; crumbs return and dust
  burn only fire at sellers = 0; generation restart does not collide with
  old sums entries.
- Deploy order: Clarinet.toml still lists book before vault, but Clarinet's
  generated deployment plan dependency-sorts to dev pay, vault, book,
  proposal (verified with initSimnet on the root manifest at b466231), so
  the documented Clarinet deploy path works.

## Coverage / honesty

First sweep of the PR #16 diff plus the surrounding book/dev-pay code paths
named above; exact traces from code reading, repo tests and the triage
numbers. Deepening before deadline: Clarinet PoC for F1 post-condition
shape, F2 epoch-consumption test at production MIN_CLEAR_USTX, and a second
pass over vault fuel interactions.
