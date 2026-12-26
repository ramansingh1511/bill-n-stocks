import { add, eq, has, hasNot, ok, setArea } from '../lib/cases.js';
import { DAY, GOOD_PW, NEW_PW, addStaff, client, login, msg, shared, world } from '../lib/world.js';

const s = shared(); export const close = s.close;
const BAD = 'Username or password is incorrect.';
const tryIn = (w, username, password) => client(w.srv.base).post('/api/auth/login', { username, password });
const START = 'A shop with an owner (owner1) and a staff login (ravi), each with their own password.';

setArea('Sign-in and passwords');
add('AUTH-01', 'positive', 'Critical', 'Right username and password sign in', START, ['Open the site.', 'Type owner1 and the right password.', 'Press Sign in.'],
  'The dashboard opens with the shop\'s name.', async () => {
    const w = await s.get(); const r = await tryIn(w, 'owner1', NEW_PW); eq(r.status, 200, 'Sign-in'); return `Signed in as ${r.body.user.username}, role ${r.body.user.role}.`; });
add('AUTH-02', 'negative', 'High', 'Wrong password is refused', START, ['Type owner1 and a wrong password.', 'Press Sign in.'], `"${BAD}" and no sign-in.`, async () => {
  const w = await s.get(); const r = await tryIn(w, 'owner1', 'wrong words here'); eq(r.status, 401, 'Sign-in'); eq(msg(r), BAD, 'Message'); return `Refused: "${msg(r)}"`; });
add('AUTH-03', 'negative', 'High', 'Unknown username gets the same message, so nobody can find out who has an account', START, ['Type nobody99 and any password.', 'Press Sign in.'], `Exactly the same message as for a wrong password: "${BAD}"`, async () => {
  const w = await s.get(); const r = await tryIn(w, 'nobody99', 'wrong words here'); eq(msg(r), BAD, 'Message'); eq(r.status, 401, 'Sign-in'); return `Refused: "${msg(r)}"`; });
add('AUTH-04', 'negative', 'Medium', 'Empty boxes ask for what is missing', START, ['Press Sign in with both boxes empty.', 'Type only a username and press Sign in.'], '"Enter your username.", then "Enter your password."', async () => {
  const w = await s.get(); const a = await tryIn(w, '', ''); const b = await tryIn(w, 'owner1', ''); eq([msg(a), msg(b)], ['Enter your username.', 'Enter your password.'], 'Messages'); return `"${msg(a)}" and "${msg(b)}"`; });
add('AUTH-05', 'edge', 'Low', 'Capitals and spaces around the username are forgiven', START, ['Type "  OWNER1 " as the username with the right password.', 'Press Sign in.'], 'Signs in.', async () => {
  const w = await s.get(); const r = await tryIn(w, '  OWNER1 ', NEW_PW); eq(r.status, 200, 'Sign-in'); return 'Signed in.'; });
add('AUTH-06', 'edge', 'High', 'The password counts capitals', START, ['Type the right password with its first letter in capitals.', 'Press Sign in.'], 'Refused.', async () => {
  const w = await s.get(); const r = await tryIn(w, 'owner1', NEW_PW[0].toUpperCase() + NEW_PW.slice(1)); eq(r.status, 401, 'Sign-in'); return 'Refused.'; });
add('AUTH-07', 'negative', 'High', '10 wrong passwords pause the username, even for the right password', START, ['Type a wrong password for ravi 10 times.', 'Now type the right password.'], 'Refused, and the message says how many minutes to wait and who can help.', async () => {
  const w = await world(); try {
    for (let i = 0; i < 10; i++) eq((await tryIn(w, 'ravi', `wrong ${i}`)).status, 401, `Try ${i + 1}`);
    const r = await tryIn(w, 'ravi', NEW_PW); eq(r.status, 429, 'Try 11'); has(msg(r), /paused for 15 more minute/, 'Message'); return `Refused: "${msg(r)}"`; } finally { await w.close(); } });
add('AUTH-08', 'edge', 'Medium', 'The pause ends after 15 minutes', 'A username just paused by 10 wrong passwords.', ['Wait 14 minutes and try the right password.', 'Wait until 15 minutes have passed and try again.'], 'Refused at 14 minutes, signs in at 15.', async () => {
  const w = await world(); try {
    for (let i = 0; i < 10; i++) await tryIn(w, 'ravi', 'wrong');
    w.srv.clock.advance(14 * 60000); eq((await tryIn(w, 'ravi', NEW_PW)).status, 429, 'At 14 minutes');
    w.srv.clock.advance(60000); eq((await tryIn(w, 'ravi', NEW_PW)).status, 200, 'At 15 minutes'); return 'Refused at 14 minutes, signed in at 15 (the test moved the clock).'; } finally { await w.close(); } });
add('AUTH-09', 'edge', 'Medium', '9 wrong passwords, then the right one: signs in and the count starts again', START, ['Type a wrong password 9 times, then the right one.', 'Sign out and type a wrong password 9 more times, then the right one.'], 'Signs in both times.', async () => {
  const w = await world(); try { for (const round of [1, 2]) { for (let i = 0; i < 9; i++) await tryIn(w, 'ravi', 'wrong'); eq((await tryIn(w, 'ravi', NEW_PW)).status, 200, `Round ${round}`); } return 'Signed in both times.'; } finally { await w.close(); } });
add('AUTH-10', 'positive', 'Medium', 'A temporary password from the owner ends the pause at once', 'Staff login ravi, paused by 10 wrong passwords.', ['As the owner open Settings > People, press Reset password for ravi and set a temporary one.', 'As ravi sign in with it straight away.'], 'Signs in and asks for a new password.', async () => {
  const w = await world(); try {
    for (let i = 0; i < 10; i++) await tryIn(w, 'ravi', 'wrong');
    eq((await w.owner.post(`/api/shop/users/${w.staff.id}/password`, { password: 'fresh tea cup 9' })).status, 200, 'Reset');
    const r = await tryIn(w, 'ravi', 'fresh tea cup 9'); eq(r.status, 200, 'Sign-in'); eq(r.body.user.mustChangePassword, true, 'Must choose a new password'); return 'Signed in at once, new password asked for.'; } finally { await w.close(); } });
add('AUTH-11', 'negative', 'Medium', 'More than 50 sign-in tries from one network in 15 minutes are stopped', START, ['From one network, try 50 different made-up usernames.', 'Try once more.'], 'The 51st try is refused with "Too many log-in attempts from your network".', async () => {
  const w = await world({ staff: false }); try { let last; let n = 0; do { last = await tryIn(w, `guess${n}`, 'x'); n += 1; } while (last.status === 401 && n < 60);
    eq(last.status, 429, `Try ${n}`); has(msg(last), /Too many log-in attempts/, 'Message'); ok(n <= 51, `Stopped only at try ${n}`); return `Stopped at try ${n} (the set-up had used ${51 - n}): "${msg(last)}"`; } finally { await w.close(); } });
add('AUTH-12', 'positive', 'High', 'A temporary password must be changed before anything else opens', 'A new staff login that has never signed in.', ['Sign in with the temporary password.', 'Try to reach New bill by its address (#new).'], 'Only the "Choose your own password" page works until a new password is saved.', async () => {
  const w = await s.get(); await w.owner.post('/api/shop/users', { username: 'newbie', name: 'New Person', password: GOOD_PW, role: 'staff' });
  const c = await login(w.srv.base, 'newbie'); const seen = [];
  for (const p of ['/api/products', '/api/dashboard', '/api/invoices', '/api/customers']) { const r = await c.get(p); eq(r.status, 403, p); seen.push(msg(r)); }
  eq((await c.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200, 'New password'); eq((await c.get('/api/products')).status, 200, 'Products afterwards'); return `Refused with "${seen[0]}", then everything opened.`; });
add('AUTH-13', 'negative', 'High', 'Weak new passwords are refused with the reason', 'Signed in as the owner, on Change password.', ['Try these new passwords: "tea cup" (7 letters), "password123", 8 spaces, "aaaaaaaaa", and your current password.'], 'Each is refused and the message says why; the old password still works.', async () => {
  const w = await s.get(); const want = [['tea cup', /at least 8/], ['password123', /too common/], ['        ', /only spaces/], ['aaaaaaaaa', /too easy/], [NEW_PW, /different from your current/]]; const seen = [];
  for (const [p, re] of want) { const r = await w.owner.post('/api/me/password', { currentPassword: NEW_PW, newPassword: p }); eq(r.status, 400, p); has(msg(r), re, p); seen.push(r.body.error.message); }
  eq((await tryIn(w, 'owner1', NEW_PW)).status, 200, 'Old password afterwards'); return seen.join(' / '); });
add('AUTH-14', 'edge', 'Medium', 'Password length limits: 8 and 128 letters are accepted, 129 is refused', 'A staff login on Change password.', ['Set an 8-letter password.', 'Set a 128-letter one.', 'Try a 129-letter one.'], 'First two saved, third refused with the limit named.', async () => {
  const w = await s.get(); const c = await addStaff(w.srv, w.owner, 'lengths'); const p128 = 'ab '.repeat(42) + 'xy';
  eq(p128.length, 128, 'test data'); eq((await c.post('/api/me/password', { currentPassword: NEW_PW, newPassword: 'k9 tea m' })).status, 200, '8 letters');
  eq((await c.post('/api/me/password', { currentPassword: 'k9 tea m', newPassword: p128 })).status, 200, '128 letters');
  const r = await c.post('/api/me/password', { currentPassword: p128, newPassword: `${p128}z` }); eq(r.status, 400, '129 letters'); eq((await tryIn(w, 'lengths', p128)).status, 200, 'Sign-in with 128 letters'); return `8 and 128 accepted; 129: "${r.body.error.message}"`; });
add('AUTH-15', 'negative', 'High', 'Changing a password needs the right current one', 'Signed in as the owner.', ['Open Change password.', 'Type a wrong current password and a good new one.', 'Press Save password.'], '"Your current password is not right." and nothing changes.', async () => {
  const w = await s.get(); const r = await w.owner.post('/api/me/password', { currentPassword: 'nope nope', newPassword: 'other good words 5' }); eq(r.status, 400, 'Save'); eq((await tryIn(w, 'owner1', NEW_PW)).status, 200, 'Old password'); return `"${r.body.error.message}"`; });
add('AUTH-16', 'positive', 'High', 'Changing the password signs out the other devices, not this one', 'The same staff login open on a phone and a laptop.', ['On the laptop change the password.', 'Use the laptop, then the phone.'], 'The laptop goes on working; the phone must sign in again.', async () => {
  const w = await s.get(); const laptop = await addStaff(w.srv, w.owner, 'twodevices'); const phone = await login(w.srv.base, 'twodevices', NEW_PW);
  eq((await phone.get('/api/products')).status, 200, 'Phone before'); await laptop.post('/api/me/password', { currentPassword: NEW_PW, newPassword: 'third good phrase 3' });
  eq([(await laptop.get('/api/products')).status, (await phone.get('/api/products')).status], [200, 401], 'Laptop and phone afterwards'); return 'Laptop still signed in, phone signed out.'; });
add('AUTH-17', 'positive', 'High', 'Sign out really ends the session', START, ['Sign in and copy the session cookie.', 'Press Sign out.', 'Use the copied cookie.'], 'The old cookie no longer opens anything.', async () => {
  const w = await s.get(); const c = await login(w.srv.base, 'owner1', NEW_PW); const cookie = [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  await c.post('/api/auth/logout'); const r = await fetch(`${w.srv.base}/api/products`, { headers: { cookie } }); eq(r.status, 401, 'Old cookie'); return 'Refused (sign in again).'; });
add('AUTH-18', 'edge', 'Medium', 'A session lasts 30 days without use, and not longer', 'Signed in on a counter device.', ['Leave the device alone for 29 days and open it.', 'On another device, leave it for 31 days.'], 'Still signed in after 29 days; must sign in after 31.', async () => {
  const w = await world({ staff: false }); try { const a = await login(w.srv.base, 'owner1', NEW_PW); w.srv.clock.advance(29 * DAY); eq((await a.get('/api/me')).status, 200, 'After 29 days');
    w.srv.clock.advance(31 * DAY); eq((await a.get('/api/me')).status, 401, '31 days later'); return 'As expected (the test moved the clock).'; } finally { await w.close(); } });
add('AUTH-19', 'edge', 'Medium', 'A device used every week stays signed in for months', 'Signed in on a counter device.', ['Open the app once a week for 20 weeks.'], 'Never asked to sign in again.', async () => {
  const w = await world({ staff: false }); try { const a = await login(w.srv.base, 'owner1', NEW_PW); for (let i = 1; i <= 20; i++) { w.srv.clock.advance(7 * DAY); eq((await a.get('/api/me')).status, 200, `Week ${i}`); } return 'Signed in all 20 weeks (the test moved the clock).'; } finally { await w.close(); } });
add('AUTH-20', 'negative', 'High', 'The session cookie can\'t be read by page scripts, and no password comes back', START, ['Sign in with the browser\'s developer tools open.', 'Look at the cookie and at the answer.'], 'The cookie is marked HttpOnly and SameSite=Lax; the answer has no password or its hash.', async () => {
  const w = await s.get(); const r = await tryIn(w, 'owner1', NEW_PW); has(r.setCookie[0], /HttpOnly/i, 'Cookie'); has(r.setCookie[0], /SameSite=Lax/i, 'Cookie'); hasNot(r.text, /password_?hash|scrypt|river lamp|mango kite/i, 'Answer'); return 'HttpOnly, SameSite=Lax; no password in the answer.'; }, );
add('AUTH-21', 'negative', 'Critical', 'Database commands typed as a username or password do nothing', START, ['Type \' OR 1=1 -- as the username and as the password.', 'Then sign in normally.'], 'Refused like any wrong sign-in, and the app still works.', async () => {
  const w = await s.get(); for (const x of ["' OR 1=1 --", "owner1' --", "'; DROP TABLE users; --", '" OR ""="']) { const r = await tryIn(w, x, x); eq(r.status, 401, x); } eq((await tryIn(w, 'owner1', NEW_PW)).status, 200, 'Normal sign-in'); return 'All refused; normal sign-in works.'; });
add('AUTH-22', 'negative', 'High', 'Another website can\'t send changes in your name', 'Signed in as the owner.', ['From a page on another website, send a "new product" request to this site.', 'Send a form that is not JSON.'], 'Both refused; nothing is added.', async () => {
  const w = await s.get(); const body = { name: 'Evil', price: '1', gstRateBp: 0, unit: 'No.', hsn: '' };
  const a = await w.owner.post('/api/products', body, { origin: 'https://evil.example' }); const b = await w.owner.call('POST', '/api/products', 'name=Evil', { 'content-type': 'application/x-www-form-urlencoded' });
  eq([a.status, b.status], [403, 415], 'Answers'); const list = (await w.owner.get('/api/products')).body.products; ok(!list.some((p) => p.name === 'Evil'), 'The product was added'); return `Refused: "${msg(a)}" and "${msg(b)}"`; });
add('AUTH-23', 'edge', 'Low', 'Hindi letters, emoji and spaces work in a password', 'A staff login on Change password.', ['Set the password "चाय समोसा ☕ 7 " (with a space at the end).', 'Sign out, sign in with it, then without the last space.'], 'Works exactly as typed; without the space it is refused.', async () => {
  const w = await s.get(); const c = await addStaff(w.srv, w.owner, 'hindi'); const p = 'चाय समोसा ☕ 7 '; eq((await c.post('/api/me/password', { currentPassword: NEW_PW, newPassword: p })).status, 200, 'Save');
  eq([(await tryIn(w, 'hindi', p)).status, (await tryIn(w, 'hindi', p.trimEnd())).status], [200, 401], 'With and without the space'); return 'Works as typed.'; });
add('AUTH-24', 'edge', 'Low', 'A huge password doesn\'t slow or crash the site', START, ['Paste 10,000 letters as the password.', 'Press Sign in.', 'Sign in normally.'], 'Refused like any wrong password; normal sign-in works.', async () => {
  const w = await s.get(); const r = await tryIn(w, 'nobody98', 'x'.repeat(10000)); eq(r.status, 401, 'Sign-in'); eq((await tryIn(w, 'owner1', NEW_PW)).status, 200, 'Normal'); return `Refused: "${msg(r)}"`; });
add('AUTH-25', 'negative', 'High', 'A switched-off login can\'t sign in and gets the ordinary message', 'Staff login switched off by the owner.', ['Sign in as that person with the right password.'], `Refused with "${BAD}"`, async () => {
  const w = await s.get(); const c = await addStaff(w.srv, w.owner, 'gone'); await w.owner.patch(`/api/shop/users/${c.id}`, { active: false }); const r = await tryIn(w, 'gone', NEW_PW); eq(r.status, 401, 'Sign-in'); eq(msg(r), BAD, 'Message'); return `Refused: "${msg(r)}"`; });
