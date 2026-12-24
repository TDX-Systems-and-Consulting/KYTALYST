// Builds a private copy of Hipshot for owner testing: node scripts/build-hipshot-test.cjs <outDir>
// Nothing shows until the owner signs in with their JobsMetrix Google account. Not used by kytalyst.com.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.resolve(process.argv[2] || 'hipshot-test');
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
for (const f of ['design.css', 'kytalyst-config.js', 'account.js', 'hipshot-builder.js', 'vendor/firebase-13.4.0.js']) fs.copyFileSync(path.join(root, f), path.join(out, f));
let html = fs.readFileSync(path.join(root, 'hipshot.html'), 'utf8');
const swap = (a, b) => { if (html.split(a).length !== 2) throw new Error('Expected once: ' + a); html = html.replace(a, () => b); };
swap('<meta charset="UTF-8">', '<meta charset="UTF-8"><meta name="robots" content="noindex,nofollow"><style>body>*:not(#testGate){display:none!important}</style>'.replace('<style>', '<style id="testHide">'));
swap('</head><body>', `</head><body>
<div id="testGate" style="max-width:420px;margin:18vh auto 0;padding:24px;text-align:center"><h1 style="font-size:28px;letter-spacing:normal;line-height:1.2">Hipshot private test</h1><p id="testMsg" role="status" style="margin:12px 0 20px">Checking your sign-in…</p><button type="button" class="budget-btn" id="testIn" hidden>Sign in with Google</button></div>
<script type="module" src="test-gate.js"></script>
<div style="padding:10px 16px;text-align:center;background:#7a4a12;color:#fff;font-size:13px">Private test. Sign-ups you enter here save to your real Hipshot leads list.</div>`);
html = html.replace(/href="\.\/"/g, 'href="hipshot.html"').replace(/<a class="daily-nav" id="hbMember" href="index.html"/, '<a class="daily-nav" id="hbMember" href="hipshot.html"');
fs.writeFileSync(path.join(out, 'hipshot.html'), html);
fs.writeFileSync(path.join(out, 'index.html'), '<!DOCTYPE html><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=hipshot.html"><title>Hipshot private test</title>');
fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
fs.writeFileSync(path.join(out, 'test-gate.js'), `import * as fb from './vendor/firebase-13.4.0.js';
const OWNER = 'travis@7pillarsgroup.org', $ = id => document.getElementById(id);
const auth = fb.getAuth(fb.initializeApp({ apiKey: 'AIzaSyDoFC2N0rrgwO-vY8SCPb3J-jKgSLYn5BQ', authDomain: 'kytrac-72d91.firebaseapp.com', projectId: 'kytrac-72d91', appId: '1:1061786207687:web:219bce6739311f43b205e2' }, 'testGate'));
fb.onAuthStateChanged(auth, u => {
  const ok = !!u && u.emailVerified && String(u.email).toLowerCase() === OWNER;
  if (ok) { $('testHide')?.remove(); $('testGate').hidden = true; return; }
  if (u) fb.signOut(auth);
  $('testMsg').textContent = u ? 'That account can\\'t open this test.' : 'Sign in with your JobsMetrix Google account.';
  $('testIn').hidden = false;
});
$('testIn').onclick = async () => { const p = new fb.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' }); try { await fb.signInWithPopup(auth, p); } catch (e) { $('testMsg').textContent = 'Sign-in did not finish (' + (e.code || e.message) + ').'; } };
`);
console.log('Built', out, fs.readdirSync(out).join(' '));
