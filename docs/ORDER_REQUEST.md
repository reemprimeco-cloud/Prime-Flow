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
mobile (any country's number is accepted — Arabic digits are converted to
English; a Kuwait number is stored as `+965XXXXXXXX`, another country typed
with `+` or `00` as `+<number>`, and only something that can't be a phone
number, under 6 or over 15 digits, is rejected); pickup or delivery (a structured Kuwait address when delivery — area,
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

## Price this

Each card in status New or Quoted has a **Price this** button. It opens an
Arabic / RTL bottom sheet (a deliberate exception to the English-only manager
UI — the pricer works in Arabic and the output is an Arabic message) with one
editable row per item, prefilled from the request:

- product → pricing mode and default material (`lib/pricing/price-this.ts`):
  cards `matt350`, flyer `matt170`, booklet `matt170`, notebook `paper80`,
  paper bag `fb250`, box `matt350`, calendar `matt350`. Booklets use
  `priceBooklet`; roll-up/banner, the three stickers and "other" start as a
  fixed unit price (`priceFixed` — the engine has no vinyl/sticker material;
  switch a row to "حسب الورق" to price it from paper).
- size is parsed from `10x10`, `10×10`, `10*10`, `10x10x10`, Arabic digits,
  mm; `A4`/`A5` when there are no numbers. Notes only *hint*: `مطفي` /
  `لامنيشن` → lamination 1 side, `وجهين` → 2 sides.
- **Boxes and bags** use `priceBox`: the customer's size is the *finished*
  size, entered as three labelled fields (box: length × width × height; bag:
  width × gusset × height). The engine derives the flat size, picks the sheet
  and pieces per sheet itself, and always die-cuts; the row shows the derived
  flat size, sheet and pieces per sheet (also in the internal section).
  "متقدم" (collapsed) holds an optional ready dieline size
  (`flatOverride`). A size that fits no digital sheet gets a clear warning
  that says to use offset, with the way out (flat size / sheet / pieces) in
  "متقدم".
- **Markup %** (optional, whole quote) overrides the tiers — empty = the
  table, by cost.
- **"متقدم"** (collapsed, every product) forces a sheet and pieces-per-sheet;
  the sheet / pieces fields are not on the main view. It opens by itself when
  a size fits no digital sheet.

All numbers come from `lib/pricing/prime-pricing-engine.ts` (`CONFIG`) — the
glue adds none. Option A / B totals, an internal-only section (cost, sheet,
ups, sheets, markup, engine notes), then three explicit actions — nothing is
ever sent automatically:

- **نسخ الرسالة** — the Arabic message for the chosen option (no cost, markup,
  reserve or the 0.250 fee; English digits; `_www.primekw.net_`).
- **واتساب** — opens `wa.me/<digits>?text=…`; marks the request Quoted.
- **اعتماد السعر** — saves the chosen option (A/B), its total and its lines on the
  request (`quote_requests.approved_quote`, migration `0031`) and moves a New
  request to Quoted. Nothing is sent to QuickBooks. The card then shows
  *Approved price: 612.500 KWD* and a **Create estimate in QB** button.
- **عرض سعر QuickBooks** (in the sheet) / **Create estimate in QB** (on the card)
  — after a confirmation (customer + total) creates an
  **Estimate** (never an invoice, never emailed — no `BillEmail`, no `/send`)
  from the **approved** price — one line per item at the real qty and a 5–6
  decimal unit price. The sheet button approves the current price first. The
  estimate's id and number are stored on the request (`qb_estimate_id`,
  `qb_estimate_number`), so the button turns into a link to the estimate and a
  second tap can never make a second one; once an estimate exists the price can no
  longer be re-approved (change it in QuickBooks). The customer is matched in QuickBooks by display name, or
  created with their mobile. Each line is booked on its product's own
  QuickBooks item (`lib/quote-requests/estimate-items.ts`: Cards, Brochure,
  Paper Sticker, Vinyl Stickers WaterProof, UV DTF Sticker, Booklet, Note Book, Paper Bag,
  Box, Desk Calendar, Roll up Banner), so sales still report per product; an
  item missing in QuickBooks falls back to **`Paper print`** (override with
  `QUICKBOOKS_ESTIMATE_ITEM_NAME`) — that one must exist. The `PrivateNote` is `Prime Flow Q-101`.

Estimates created through the API don't carry the Terms & Conditions memo
(bank/IBAN) that the QuickBooks template adds in the UI — add it in QuickBooks
before sending the estimate from there, if you do.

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
