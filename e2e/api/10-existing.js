// Cases covered by the app's own automated tests in test/. Each was read first, to be sure it checks the result
// written here; the case passes only when that very test passes in this run.
import { spawnSync } from 'node:child_process';
import { add, fail, setArea } from '../lib/cases.js';

const root = new URL('../../', import.meta.url).pathname;
const runs = new Map();
function results(file) {
  if (!runs.has(file)) {
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-force-exit', `test/${file}`], { cwd: root, encoding: 'utf8', env: { ...process.env }, timeout: 120000 });
    runs.set(file, new Map([...r.stdout.matchAll(/^(not ok|ok) \d+ - (.*)$/gm)].map((m) => [m[2].replace(/\\#/g, '#').replace(/\\\\/g, '\\'), m[1] === 'ok'])));
  }
  return runs.get(file);
}
const link = (file, start) => async () => {
  const hit = [...results(file)].find(([name]) => name.startsWith(start));
  if (!hit) fail(`The test "${start}…" was not found in test/${file}`);
  if (!hit[1]) fail(`The test "${hit[0]}" in test/${file} failed`);
  return `Passed: test/${file}, "${hit[0].slice(0, 90)}${hit[0].length > 90 ? '…' : ''}"`;
};
const ex = (id, type, sev, title, data, steps, want, file, start) => add(id, type, sev, title, data, steps, want, link(file, start), { how: `The app's own automated test, test/${file}` });
const W = 'whatsapp.test.js';
const CON = 'WhatsApp connected to the stand-in for Meta (no real message is sent).';

setArea('WhatsApp bills (stand-in for Meta)');
ex('WA-01', 'positive', 'High', 'A bill goes out as a PDF and moves from Sent to Delivered to Read', CON, ['Tick Send on WhatsApp on New bill, type the customer\'s mobile and save.', 'Watch the WhatsApp box on the bill.'], 'The bill is saved first; the customer gets the PDF with name, shop, number and amount; the status only moves forward.', W, 'a good send');
ex('WA-02', 'negative', 'High', 'Connecting with a wrong key, a bad id or another number\'s id is refused in plain words, and no key is ever shown again', 'Settings > WhatsApp, not connected.', ['Try a wrong access key, letters in the Phone number ID, and an id the key can\'t use.', 'Connect properly and look for the key anywhere.'], 'Each refused with its reason; the key never comes back; staff can\'t open these settings.', W, 'connecting');
ex('WA-03', 'edge', 'Medium', 'Mobile numbers in every usual form are understood; landlines, toll-free, foreign and short ones are refused', CON, ['Type 9876543210, 09876543210, +91-98765-43210, 0091 98765 43210; then 0751 2345678, 1800 123 4567, +1 415 555 0100, 98765 4321.'], 'First four go to the same mobile; the others refused, each with its reason.', W, 'numbers');
ex('WA-04', 'negative', 'High', 'Not connected, switched off or a bad number: the bill is still saved', 'WhatsApp not connected, then switched off.', ['Save a bill with a WhatsApp send in each state.'], 'Bill saved every time, with the reason it was not sent beside it.', W, 'not connected, switched off');
ex('WA-05', 'negative', 'High', 'When Meta refuses (expired key, template missing or paused, no balance, limits, account blocked) the reason is plain', CON, ['Make the stand-in answer with each of 13 refusals and send a bill.'], 'Failed, each time with its own reason; key problems also show in Settings.', W, 'Meta refuses');
ex('WA-06', 'edge', 'High', 'Meta slow or cut off: "Not sure it went", never sent again by itself', CON, ['Make the stand-in hang, drop the line and answer 503.'], '"Not sure it went" when it may have gone, "Failed" when it can\'t have; Send again works.', W, 'Meta slow');
ex('WA-07', 'edge', 'High', 'A double tap, a repeated request or two devices send the bill once', CON, ['Press Send on WhatsApp twice, and on two devices at once.', 'Press Send again.'], 'One message; a second only after a clear yes.', W, 'once only');
ex('WA-08', 'edge', 'Medium', 'The server restarts while sending', CON, ['Stop the server with one bill waiting and one half sent; start it.'], 'The waiting one goes; the half-sent one becomes "Not sure it went".', W, 'restart or sleep');
ex('WA-09', 'edge', 'High', 'Cancelled bills are not sent, and disconnecting stops a send under way', CON, ['Send a cancelled bill.', 'Cancel a bill that waits to go.', 'Disconnect while a PDF is going up.'], 'Nothing reaches the customer in any of the three.', W, 'cancelled bills are not sent');
ex('WA-10', 'edge', 'Medium', 'Hindi names and 100 lines: the PDF has several pages and the Hindi letters', CON, ['Send a bill with 100 lines, Hindi product names and a very long customer name.'], 'Sent; 4 pages or more; the Hindi font is inside.', W, 'long names');
ex('WA-11', 'negative', 'Critical', 'Each shop uses only its own WhatsApp number and key', 'Two shops, each connected to its own number.', ['Send a bill from each.', 'Try to see or send the other shop\'s bill.'], 'Each goes from its own number; the other shop\'s bill can\'t be seen.', W, 'shops stay apart');
ex('WA-12', 'negative', 'High', 'Forged delivery reports change nothing', CON, ['Send a report with a wrong signature, none, for another number, and for an unknown message.'], 'Refused or ignored; the bill stays at Sent.', W, 'status reports');
ex('WA-13', 'positive', 'Medium', 'Test message, switching off and disconnecting work and are logged', CON, ['Send a test message, switch sending off, disconnect.'], 'The sample bill TEST-0001 arrives; both steps are in Activity.', W, 'the owner can send a test message');

setArea('Backup and restore');
ex('BAK-01', 'positive', 'Critical', 'The nightly backup holds every shop and loads into an empty database', 'Two shops, each with a bill and stock.', ['Run the backup.', 'Load one shop\'s file into a new, empty database.'], 'The bill GST/26-27/0001 and 3 in stock are there, selling below zero is still refused, and no token is in the files.', 'backup.test.js', 'the nightly backup');
ex('BAK-02', 'edge', 'High', 'One shop\'s broken database doesn\'t stop the others\' backup', 'Two shops, one with an unreachable database.', ['Run the backup.'], 'The other shop and the main database are saved; the broken one is named.', 'backup.test.js', 'one unreachable');
ex('BAK-03', 'negative', 'High', 'A shop\'s own backup holds no logins', 'One shop\'s backup kit.', ['Run it and look for users, sessions and other shops.'], 'Only that shop\'s own data.', 'backup.test.js', "a shop's own backup kit");
ex('BAK-04', 'negative', 'High', 'No WhatsApp key in logs or backups', CON, ['Cause a failed send, run the backup, search logs and files for the key.'], 'Not there.', W, 'no key or secret');

setArea('Databases and updates');
ex('DB-01', 'edge', 'Critical', 'One shop\'s database down or blocked: only that shop stops, and it comes back', 'Two shops.', ['Block shop A\'s database.', 'Use both shops.', 'Unblock it and press Check again now.'], 'Shop A sees "try again in a minute"; shop B works; the administrator sees the reason.', 'shopdb.test.js', "one shop's database down");
ex('DB-02', 'negative', 'High', 'An expired database token is refused when added and can be replaced', 'A shop whose token expired.', ['Paste a new token in Manage > Shop\'s database.'], 'The shop works again.', 'shopdb.test.js', 'a wrong or expired token');
ex('DB-03', 'edge', 'High', 'An update that fails for one shop leaves its data as it was', 'Two shops; an update that can\'t work on one.', ['Start the new version.'], 'That shop stops safely with its data untouched; the other is updated.', 'shopdb.test.js', 'a migration that fails');
ex('DB-04', 'negative', 'Critical', 'A copy of one shop\'s database can\'t be given to another shop', 'A copy of shop one\'s database.', ['Add it as a new shop\'s database, then as shop two\'s.'], 'Both refused; shop one itself may use it.', 'shopdb.test.js', "a database that already holds");
ex('DB-05', 'edge', 'High', 'Older shops moved to GST on bills without GSTIN keep all else', 'A database from before that change.', ['Start the new version twice.'], 'Shops with a GSTIN moved once and logged; shops without one unchanged.', 'migrations.test.js', 'existing shops with a GSTIN');
ex('DB-06', 'edge', 'Medium', 'More shops than open connections allowed: all still work', '4 shops, at most 2 open at once.', ['Use all four in turn, twice.'], 'All work.', 'shopdb.test.js', 'only so many');
