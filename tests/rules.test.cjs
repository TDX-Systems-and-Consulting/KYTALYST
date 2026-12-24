// Firestore security rules. Needs the Firestore emulator (runs in CI):
//   npx firebase emulators:exec --only firestore --project demo-kytalyst "node --test tests/rules.test.cjs"
const { test, before, after } = require('node:test');
const fs = require('node:fs');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc, collection, getDocs } = require('firebase/firestore');

let env;
const OWNER_EMAIL = { email: 'travis@7pillarsgroup.org' };
const deal = (over = {}) => Object.assign({ id: '123-test-st', address: '123 Test St', status: 'analyzing', purchasePrice: 160000,
  arv: 255000, arvOverridden: false, hipshot: 30000, assumptions: {}, results: null, scan: { listPrice: 160000 } }, over);
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-kytalyst', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { if (env) await env.cleanup(); });

test('owners manage their own deals and profile', async () => {
  const db = env.authenticatedContext('alice', OWNER_EMAIL).firestore();
  await assertSucceeds(setDoc(doc(db, 'users/alice/deals/123-test-st'), deal()));
  await assertSucceeds(getDoc(doc(db, 'users/alice/deals/123-test-st')));
  await assertSucceeds(getDocs(collection(db, 'users/alice/deals')));
  await assertSucceeds(setDoc(doc(db, 'users/alice'), { assumptions: { holdMonths: 6 }, email: 'a@example.com' }));
  await assertSucceeds(deleteDoc(doc(db, 'users/alice/deals/123-test-st')));
});
test('nobody reads or writes another user or signed-out', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'users/alice/deals/123-test-st'), deal()));
  const bob = env.authenticatedContext('bob', { email: 'bob@example.com' }).firestore();
  const anon = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(bob, 'users/alice/deals/123-test-st')));
  await assertFails(getDocs(collection(bob, 'users/alice/deals')));
  await assertFails(setDoc(doc(bob, 'users/alice/deals/x'), deal({ id: 'x' })));
  await assertFails(getDoc(doc(anon, 'users/alice/deals/123-test-st')));
});
test('bad deal shapes are rejected', async () => {
  const db = env.authenticatedContext('alice', OWNER_EMAIL).firestore();
  await assertFails(setDoc(doc(db, 'users/alice/deals/123-test-st'), deal({ id: 'other' })));
  await assertFails(setDoc(doc(db, 'users/alice/deals/123-test-st'), deal({ status: 'sold-to-me' })));
  await assertFails(setDoc(doc(db, 'users/alice/deals/123-test-st'), deal({ purchasePrice: '160000' })));
  await assertFails(setDoc(doc(db, 'users/alice/deals/123-test-st'), deal({ extra: true })));
  await assertFails(setDoc(doc(db, 'users/alice'), { role: 'admin' }));
});
test('scan usage is read-only to its owner and never writable from the browser', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'usage/alice/days/2026-11-21'), { scans: 3 }));
  const db = env.authenticatedContext('alice', OWNER_EMAIL).firestore();
  await assertSucceeds(getDoc(doc(db, 'usage/alice/days/2026-11-21')));
  await assertFails(setDoc(doc(db, 'usage/alice/days/2026-11-21'), { scans: 0 }));
  await assertFails(getDoc(doc(env.authenticatedContext('bob', { email: 'bob@example.com' }).firestore(), 'usage/alice/days/2026-11-21')));
});

test('a different email cannot use the database even on its own records (invite-only)', async () => {
  const stranger = env.authenticatedContext('mallory', { email: 'mallory@example.com' }).firestore();
  await assertFails(setDoc(doc(stranger, 'users/mallory/deals/123-test-st'), deal()));
  await assertFails(setDoc(doc(stranger, 'users/mallory'), { email: 'mallory@example.com' }));
  await assertFails(getDocs(collection(stranger, 'users/mallory/deals')));
});

test('Hipshot sign-ups: anyone can add a good one; only the owner reads; nobody edits', async () => {
  const { serverTimestamp } = require('firebase/firestore');
  const lead = (over = {}) => Object.assign({ kind: 'hipshot', visitor: 'v1', name: 'Sam', email: 'sam@example.com', zip: '63301', emailOk: false, low: 1, high: 2, hipshot: 1.5, summary: 's', createdAt: serverTimestamp() }, over);
  const anon = env.unauthenticatedContext().firestore(), owner = env.authenticatedContext('alice', OWNER_EMAIL).firestore(), bob = env.authenticatedContext('bob', { email: 'bob@example.com' }).firestore();
  await assertSucceeds(setDoc(doc(anon, 'hipshotLeads/a1'), lead()));
  await assertSucceeds(setDoc(doc(anon, 'hipshotLeads/a2'), lead({ kind: 'bid', propertyStatus: 'own', phone: '314-555-0100', address: '1 Main St' })));
  await assertFails(setDoc(doc(anon, 'hipshotLeads/a1'), lead({ name: 'Changed' })));
  await assertFails(getDoc(doc(anon, 'hipshotLeads/a1')));
  await assertFails(getDocs(collection(bob, 'hipshotLeads')));
  await assertSucceeds(getDocs(collection(owner, 'hipshotLeads')));
  await assertFails(deleteDoc(doc(anon, 'hipshotLeads/a1')));
  for (const bad of [{ email: 'nope' }, { zip: '6330' }, { kind: 'admin' }, { extra: 1 }, { name: '' }, { emailOk: 'yes' }, { createdAt: new Date(0) }, { summary: 'x'.repeat(6001) }, { hipshot: '5' }])
    await assertFails(setDoc(doc(anon, 'hipshotLeads/bad'), lead(bad)));
});
