# How Shop Billing is built

The same structure and security practices as UPSC Recall.

## Parts

- **Website:** one Node 22 server (Express) serving the API under `/api` and the screens (React, built by Vite).
- **Main database** (Turso): shops, users, sessions, login limits, feature switches, admin activity.
- **One database per shop** (Turso, any account): products, designs, serial numbers, stock receipts and movements,
  customers (GST and non-GST books), bill counters, bills and their lines, daily totals, activity.
- **Shared code** (`shared/`): GST maths, number to words, validation and dates, used by both the server and the
  screens, so the bill preview and the saved bill always agree.

## Layers (src/)

| Folder | Does |
| --- | --- |
| `http/` | Routes, sign-in checks, roles, same-origin checks, security headers, error answers |
| `services/` | The rules: who may do what, GST, bill numbering, stock |
| `repositories/` | The only place with SQL, always with parameters |
| `db/` | Opening databases, migrations (`migrations/main`, `migrations/shop`), the pool of open shop databases |
| `lib/` | Password hashing, token encryption, rate limits, timing |

## Shop separation

The shop comes only from the signed-in user's session, never from the address or the request body. Each request
gets that shop's database from a pool (at most `MAX_OPEN_SHOPS` open at once). A shop's database token is encrypted
with AES-256-GCM under `SHOP_TOKEN_KEY`; only Turso addresses are accepted online, and a database that already holds
another shop's data is refused. If a shop's database is down, only that shop gets "try again in a minute".

## Bills and stock

Every bill is saved in one database transaction: the next number for its book and financial year (`GST/26-27/0001`,
`NG/26-27/0001`, starting again each 1 April), the bill, its lines, the stock taken off each design, serial numbers
marked sold, stock history and the day's totals. Rules inside the database refuse stock below zero (unless the owner
allows it), selling a serial number twice and changing a saved bill. Each bill carries a key from the device, so a
double tap or a retry never saves it twice. Money is kept in paise and tax is worked out per line, then rounded off to
the rupee, as on your sample invoice.

## Security

scrypt password hashing with a queue, the same error for a wrong username or password, lockout after 10 wrong tries
in 15 minutes, sessions as random tokens stored only as hashes, HttpOnly cookies, strict Content-Security-Policy,
same-origin checks on every change, roles (platform admin, owner, staff) checked on the server, CSV exports that
can't run formulas in Excel.

## Tests

`npm test`: security, shop separation, a shop's database down or with a bad token, failed migrations, bills against
your sample invoice, stock, serial numbers, many devices billing the same stock at once, backups and restores, and
the main screens. `npm run loadtest` and `npm run devices` measure speed and concurrent billing.
