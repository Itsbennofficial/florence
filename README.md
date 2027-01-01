# Florence

Online flower shop with a built-in card designer, live at **[7lorence.com](https://7lorence.com)**.

![Florence home page](.github/screenshot.jpg)

## What it does

- **Shop:** catalogue, search, cart, multi-currency prices and delivery options
- **Card designer:** text, stickers, photos, drawing and QR links on a free-form canvas, with print-size PDF output
- **Group cards:** one card signed by many people, plus video message cards
- **Checkout:** Paystack payments, order tracking and customer accounts
- **Admin:** orders, print queue, reviews and enquiries
- **Mail:** receipts, sign-in links and eCard delivery through a job queue

## How it is built

Node.js with no framework and no npm dependencies. Pages are rendered on the server and data lives in SQLite.

| Folder | Contents |
|---|---|
| `server/` | HTTP server, orders, payments, mail and the card renderer |
| `templates/` | Server-rendered pages |
| `public/` | Styles, scripts, fonts and card artwork |
| `data/` | Catalogue, page copy and card designs |
| `tools/` | Import and image scripts |
| `tests/` | End-to-end checks |

## Running it

Needs Node.js 22.

```bash
node server/server.js        # http://localhost:8091
python3 tests/e2e.py         # with the server running
```

Product and event photographs are not in the repository, so image slots will be empty on a fresh clone.

## Rights

Shared as a portfolio piece. The code, brand and artwork are not licensed for reuse.
