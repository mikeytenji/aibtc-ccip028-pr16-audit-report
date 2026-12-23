// PoC F1 (CCIP-028 PR #16 @ b466231): does leave()'s dust burn break
// deny-mode post-conditions on the last seller's exit?
// Local Clarinet simnet only, repo harness (mock MIA), no keys/funds.
// Run from repo/: node ../poc-f1-postconditions.mjs
import { initSimnet } from '@stacks/clarinet-sdk';
import { Cl, Pc, PostConditionMode, cvToString } from '@stacks/transactions';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const manifest = resolve(here, 'tests/.build/harness/Clarinet.toml');
const B = 'ccd015-redemption-book-mia-stx';
const u = Cl.uint;

async function world() {
  const sim = await initSimnet(manifest, true, { trackCoverage: false, trackCosts: false });
  const accounts = sim.getAccounts();
  const admin = accounts.get('deployer');
  const w = {
    sim, admin, book: `${admin}.${B}`, token: `${admin}.mock-mia`,
    alice: accounts.get('wallet_1'), bob: accounts.get('wallet_2'),
    call: (fn, args = [], sender = accounts.get('wallet_1'), opts) =>
      sim.callPublicFn(B, fn, args, sender, opts),
    read: (fn, args = []) => sim.callReadOnlyFn(B, fn, args, admin).result,
  };
  w.info = () => w.read('get-info').value;
  w.num = (k) => w.info()[k].value;
  w.position = (who) => {
    const p = w.read('get-position', [Cl.principal(who)]);
    return p.type === 'none' ? null
      : { pool: p.value.value.pool.value, mia: p.value.value.mia.value, ustx: p.value.value.ustx.value };
  };
  w.pool = (t) => {
    const v = w.read('get-pool', [u(t)]).value;
    return { mia: v.mia.value, sellers: v.sellers.value, price: v['price-scaled'].value };
  };
  w.fundTo = (target) => {
    const now = w.num('budget-ustx');
    if (target > now) must(sim.transferSTX(target - now, w.book, admin));
  };
  w.mineTo = (h) => { const n = Number(h - BigInt(sim.burnBlockHeight)); if (n > 0) sim.mineEmptyBurnBlocks(n); };
  // init like repo tests: admin is extension, min-deposit 10, par set
  must(sim.callPublicFn('mock-base-dao', 'set-extension', [Cl.principal(admin), Cl.bool(true)], admin));
  must(w.call('set-min-deposit', [u(10)], admin));
  must(w.call('update-par', [], admin));
  return w;
}
function must(r) {
  if (r.result.type !== 'ok') throw new Error('setup failed: ' + cvToString(r.result));
  return r;
}
function show(label, thunk) {
  try {
    const r = thunk();
    const burns = (r.events || []).filter(e => e.event === 'ft_burn_event')
      .map(e => `${e.data.sender} burned ${e.data.amount}`);
    console.log(`${label}: result=${cvToString(r.result)} burns=[${burns.join('; ')}]`);
    return r.result.type === 'ok';
  } catch (e) {
    console.log(`${label}: ABORTED (tx rolled back) :: ${String(e.message || e).split('\n')[0]}`);
    return false;
  }
}
// dust setup from repo test 'rounding dust nobody owns does not set the price':
// alice 1001 + bob 1000 in pool 5, partial clear, alice leaves first,
// bob is last seller with 1 micro-MIA ownerless dust in the pool.
async function dustWorld() {
  const w = await world();
  must(w.call('deposit', [u(5), u(1001)], w.alice));
  must(w.call('deposit', [u(5), u(1000)], w.bob));
  w.fundTo(1000n * w.pool(5).price / 100_000_000n);
  w.mineTo(w.num('closes-at'));
  must(w.call('clear', [], w.admin));
  return w;
}
const deny = (pcs) => ({ postConditions: pcs, postConditionMode: PostConditionMode.Deny });
const bookMia = (w, amt) => Pc.principal(w.book).willSendEq(amt).ft(w.token, 'miamicoin');
const bookStx = (w, amt) => Pc.principal(w.book).willSendEq(amt).ustx();

// --- C control: NOT last seller, deny PC book willSendEq(mia)+STX -> expect ok
{
  const w = await dustWorld();
  const a = w.position(w.alice);
  console.log(`\nC control not-last: alice mia=${a.mia} ustx=${a.ustx} pool5=${JSON.stringify(w.pool(5), (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  show('C alice withdraw deny[book MIA eq mia, book STX eq ustx]', () => w.call('withdraw', [u(a.mia)], w.alice, deny([bookMia(w, a.mia), bookStx(w, a.ustx)])));
}
// --- A F1: LAST seller withdraw, same documented PC shape -> abort if burn counts
{
  const w = await dustWorld();
  must(w.call('withdraw', [u(w.position(w.alice).mia)], w.alice));
  const b = w.position(w.bob);
  console.log(`\nA F1 last-seller: bob mia=${b.mia} ustx=${b.ustx} pool5 mia=${w.pool(5).mia} sellers=${w.pool(5).sellers} (dust=${w.pool(5).mia - b.mia})`);
  show('A bob withdraw deny[book MIA eq mia, book STX eq ustx]', () => w.call('withdraw', [u(b.mia)], w.bob, deny([bookMia(w, b.mia), bookStx(w, b.ustx)])));
  console.log(`A after: bob position=${JSON.stringify(w.position(w.bob), (k, v) => typeof v === 'bigint' ? v.toString() : v)} pool5 mia=${w.pool(5).mia}`);
}
// --- D loosened: last seller, book willSendEq(mia+dust) -> ok iff burn counts as sent
{
  const w = await dustWorld();
  must(w.call('withdraw', [u(w.position(w.alice).mia)], w.alice));
  const b = w.position(w.bob);
  const dust = w.pool(5).mia - b.mia;
  console.log(`\nD loosened: bob mia=${b.mia} dust=${dust}`);
  show('D bob withdraw deny[book MIA eq mia+dust, book STX eq ustx]', () => w.call('withdraw', [u(b.mia)], w.bob, deny([bookMia(w, b.mia + dust), bookStx(w, b.ustx)])));
}
// --- E move: last seller move, documented seller+book willSendEq(mia) -> abort if burn counts
{
  const w = await dustWorld();
  must(w.call('withdraw', [u(w.position(w.alice).mia)], w.alice));
  const b = w.position(w.bob);
  console.log(`\nE move last-seller: bob mia=${b.mia} ustx=${b.ustx} pool5 mia=${w.pool(5).mia}`);
  show('E bob move->6 deny[seller MIA eq mia, book MIA eq mia, book STX eq ustx]', () => w.call('move', [u(6)], w.bob, deny([
      Pc.principal(w.bob).willSendEq(b.mia).ft(w.token, 'miamicoin'),
      bookMia(w, b.mia), bookStx(w, b.ustx)])));
}
// --- B control: no dust (sole seller, no clear), deny PC eq mia -> expect ok
{
  const w = await world();
  must(w.call('deposit', [u(5), u(1000)], w.bob));
  const b = w.position(w.bob);
  console.log(`\nB control no-dust: bob mia=${b.mia} pool5 mia=${w.pool(5).mia}`);
  show('B bob withdraw deny[book MIA eq mia]', () => w.call('withdraw', [u(b.mia)], w.bob, deny([bookMia(w, b.mia)])));
}
console.log('\nDONE');
