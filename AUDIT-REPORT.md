# Audit CCIP-028 PR #16 — dust burn, clear pulls vault STX, dev address move

Commit tested: `b4662319920eac28de02ec79a15f5d98089524e5031c54b8451dcbfd0c148a96`
(branch `fix/book-pools-dust-fuel-devs` of Rapha-btc/ccip028). Read first:
`README-audit-bounty-mxy6oap1.md` (triage) and `SPEC-ccd015-pool-book.md`,
then the diff vs PR #14 `35b5d38` and all four in-scope contracts.

**Revision 2026-12-23 (deepened at the same URL): F1 is now proven by an
executed Clarinet simnet PoC** (`poc-f1-postconditions.mjs` +
`poc-f1-output.txt` in this repo) — the FT dust burn DOES count as "sent"
for post-conditions (`500 SentEq 501`), so the last seller's withdraw/move
abort under the documented deny-mode pattern. Dedup re-checked 2026-12-23:
12 submissions total, none new since our filing; a second sweep of the
PR #16 diff found no further unclaimed issue stronger than F1.

## Dedup — credited, not re-claimed

Checked at filing time (11 submissions already in) and re-checked
2026-12-23 (12 total incl. ours, no new competitor claims): the
stub/stale-seller bypass of the dust burn (keep 1 micro-MIA, sellers never
reaches 0, ownerless dust still sets the clearing price; first reported by
Iskander-Agent `mxzftvhb797c3aa1ca77` 01:12Z, duplicated 4x),
preview-clear/get-budget not counting vault STX (`mxzg6l49ebe5096bc28d`),
burn-pool-dust not counted in get-info total-burned-mia
(`mxzg79ytc7e2c0b3620f`), and a sub-1-STX clear still advancing the epoch
(`mxzgslf4ce65a13301a2` — our F2 below was found independently but filed
later, so it is credited to that reporter and kept only as corroboration,
not claimed). None of those is re-claimed below. Nothing from the bounty's
not-paid list or the mxy6oap1/mxv3m06w triage is re-claimed.

## F1 Medium (new, book `leave`, PROVEN executed): the dust burn breaks deny-mode post-conditions on the last seller's exit — move/withdraw always abort under the documented PC pattern

PR #14 made `move` send the seller's MIA out and back precisely so the
seller's post-condition protects the position (SPEC: "a move needs the
seller's MIA post-condition"; README-ccip028-activation: "a post-condition
on the seller's MIA (and the book's)"). The documented deny-mode pattern is
therefore: seller willSendEq(mia) MIA, book willSendEq(mia) MIA.

PR #16 `leave` (ccd015-redemption-book-mia-stx.clar L920-961, burn
L937-949) adds a second MIA movement out of the book inside the same
transaction whenever the last seller leaves a pool with dust > 0: it burns
`dust = pool.mia - sub`. Post-conditions track every asset movement out of
a principal, and the executed PoC below settles that an FT burn counts as
sent: the book's total MIA sent is `mia + dust`, not `mia`, and the
deny-mode transaction aborts on post-condition failure, rolling everything
back (position and pool unchanged — the seller stays in).

### Executed proof (Clarinet simnet, repo harness at b466231, mock MIA)

Setup is the repo's own dust scenario (`tests/book/book.test.ts`,
"rounding dust nobody owns does not set the price"): alice 1001 + bob 1000
micro-MIA in pool 5, partial clear, alice leaves first; bob is the last
seller with mia=500, pool mia=501 (dust=1), ustx=94952. Full script and
raw output in this repo; summary:

```
C control not-last: alice mia=500 ustx=95047 pool5 mia=1001 sellers=2
C alice withdraw deny[book MIA eq mia, book STX eq ustx]: result=(ok u0) burns=[]
A F1 last-seller: bob mia=500 ustx=94952 pool5 mia=501 sellers=1 (dust=1)
A bob withdraw deny[book MIA eq mia, book STX eq ustx]: ABORTED (tx rolled back) ::
  Post-condition check failure on fungible asset ...mock-mia::miamicoin owned by
  ...ccd015-redemption-book-mia-stx: 500 SentEq 501
A after: bob position={pool 5, mia 500, ustx 94952} pool5 mia=501   (unchanged)
D loosened: bob mia=500 dust=1
D bob withdraw deny[book MIA eq mia+dust, book STX eq ustx]: result=(ok u0)
  burns=[book burned 1]
E move last-seller: bob mia=500 ustx=94952 pool5 mia=501
E bob move->6 deny[seller MIA eq mia, book MIA eq mia, book STX eq ustx]:
  ABORTED (tx rolled back) :: ... 500 SentEq 501
B control no-dust: bob mia=1000 pool5 mia=1000
B bob withdraw deny[book MIA eq mia]: result=(ok u0) burns=[]
```

The controls isolate the cause: same PC shape succeeds when the seller is
not last (C, no burn), when there is no dust (B), and when the book PC is
loosened to mia+dust (D, burn fires) — so the abort in A/E is exactly the
dust burn being counted as MIA sent by the book.

Dust > 0 is the normal state after partial clears (the triaged case left
1,093,613 micro-MIA in pool 0; the repo's own new test burns 1 micro-MIA on
the last withdraw from pool 5). So for the last seller of any pool that has
been partially cleared:

- `move` to another pool aborts under seller+book willSendEq(mia) PCs
  (executed, E);
- full `withdraw` aborts under book willSendEq(amount) PC (executed, A);
- by the same `leave` path (code-traced, not separately executed):
  `claim`/`claim-for`/`claim-many` with compounded mia = 0 (bought-out or
  rescale-zeroed position) aborts under any deny-mode PC set that does not
  anticipate the burn — one such seller in a claim-many batch aborts the
  whole batch; and `deposit` into a different pool with a mia = 0 position
  in the old pool aborts under the deny-mode seller willSendEq(amount) PC
  that `bots/redeem-arb.mjs` itself uses for deposit (its withdraw/clear/
  claim calls use allow mode + no-outflow PCs, so the repo bots are hit
  only on that deposit path; wallets/frontends following the documented
  deny pattern are hit on move/withdraw).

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

## Checked clean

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
- Second sweep 2026-12-23 of the full PR #16 diff (book leave/MIN_CLEAR/
  fuel, dev-pay propose/confirm, vault/proposal comment-only changes):
  no further unclaimed issue found; the burn's unwrap-panic relies on the
  book holding every pool's MIA, which the fuzz conservation invariant
  covers.

## Coverage / honesty

F1 withdraw and move aborts are executed in simnet with controls (above);
the claim/deposit mia=0 variants share the same `leave` burn and are
code-traced only. F2/F3 are exact code traces. PoC runs against the repo
harness (mock MIA with a real ft-burn? ledger) at the audited commit; the
post-condition accounting it exercises is Clarity VM behaviour, not mock
behaviour.
