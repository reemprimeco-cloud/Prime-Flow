# Public Order Request Form → Quote Requests

A public, unauthenticated page (`/order-request`) a customer fills in
themselves. It does **not** create an order. It sends the manager a **quote
request**: the shop prices it, sends the customer a quote, and the order
reaches the production board later — through the QuickBooks invoice, once it
is paid.

```
customer fills the form ─▶ quote request (manager only, push notification)
        ─▶ manager copies it to the pricer, sends the quote on WhatsApp
        ─▶ customer agrees ─▶ manager invoices in QuickBooks
        ─▶ customer pays ─▶ order appears on the dashboard
```

## The form

Per item, four fields only:

1. **Product** — chosen from a list: business cards, brochure / flyer, paper
   sticker, waterproof sticker, UV sticker, booklet, notepad, paper bag, box,
   calendar, roll-up / banner, or "something else" (then the notes are
   required — they are all the shop has to go on).
2. **Size** — free text, with an example for the chosen product as the
   placeholder (e.g. `9×5.5 سم` for business cards). Required.
3. **Quantity** — a whole number.
4. **Notes / extras** — optional free text ("lamination, double-sided, special
   cutting, design…").

Plus an optional design file or reference photo; the customer's name and
mobile; pickup or delivery (a structured Kuwait address when delivery — area,
block, street, building — which is what Armada prices from); and an optional
preferred date and time. "Add item" repeats the four fields.

The form is bilingual (Arabic default, English toggle). After submitting the
customer sees "We received your request and will reply with a quote" and a
reference number (`Q-101`…). **No price is ever shown.**

### Paper is internal

The customer is never asked about paper or gsm. It is decided from the product
(`lib/quote-requests/products.ts`) and shown to staff only:

| Product | Paper |
|---|---|
| Business cards | 300–350 gsm |
| Brochure / flyer | 170 gsm |
| Stickers | the sticker type chosen (paper / waterproof / UV) |
| Booklet | 170 gsm |
| Notepad | 80 gsm |
| Paper bag | 250 gsm |
| Box | 300–350 gsm |
| Calendar | 350 gsm |
| Roll-up / banner | standard material |

Change a row in `products.ts` and every request — old ones included — shows the
new paper; it is derived at display time, not stored.

## What happens on submit

`submitOrderRequest` (`lib/actions/order-request.ts`, no auth):

1. Validates (`lib/validation/order-request.ts`).
2. Uploads any attachments to the private buckets under
   `quote-requests/<request id>/` — *before* inserting, so a failed upload
   saves nothing and a retry can't create a duplicate.
3. Inserts the `quote_requests` row (+ `quote_request_files`).
4. After the response: a Web Push to every admin ("طلب تسعير جديد Q-101 —
   name — product"), and a realtime broadcast to refresh open pages.

It does not touch `orders`, the board, stats, the TV, the audit log, or any
customer/employee WhatsApp.

## The manager page — `/quote-requests`

Admin-only. A "Quote Requests" item in the nav with a red count of new
requests (a dot on the mobile "More" tab). Filter by New / Quoted / Invoiced /
Closed / All. Each request shows the customer, mobile, every item (product,
size, quantity, **paper**, notes), the hand-over, and attachments, with:

- **Copy request** — the whole request as plain Arabic text, with name and
  mobile, ready to paste to the pricer.
- **WhatsApp** — opens a chat with the customer (`wa.me`), so the manager
  sends the quote from her own phone. No Meta template is needed.
- **Mark quoted / Mark invoiced / Close / Reopen** — manual bookkeeping so the
  list doesn't pile up. It never creates an order or touches QuickBooks.

## Getting the link to customers

This app never sends the `/order-request` link itself — that's the
**WhatsApp Business App's own auto-reply / greeting message / quick reply**
feature (configured on your phone in the WhatsApp Business App, or in Meta
Business Suite), completely separate from this app's Twilio integration. e.g.

```
Thanks for reaching out! Send us your request here and we'll reply with a quote:
https://<your-domain>/order-request
```

## Notes

- **Push needs set-up once per device**: the manager turns notifications on
  from the sidebar's notification toggle, and the deployment needs the VAPID
  keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`). Without either, the request is
  still saved and listed — only the push is skipped.
- When invoicing in QuickBooks, put the customer's mobile on the QuickBooks
  customer: the order that arrives after payment takes its WhatsApp number
  from there.
- Requests that came in before this change are ordinary orders already on the
  board; they are unaffected.
