-- "Price this" now keeps what the manager approved, and the QuickBooks
-- estimate made from it, on the quote request itself.
--
-- Before this the approved price lived only in the open sheet: closing it or
-- refreshing the page lost the price and the estimate link, and nothing
-- stopped an estimate being made twice. Additive and nullable — existing
-- requests simply have no approved price yet.

alter table quote_requests
  -- { option: 'A' | 'B', total: number, lines: [{ product, description, qty, unitPrice, amount }] }
  add column approved_quote jsonb,
  -- The QuickBooks Estimate created from the approved price (never an invoice).
  add column qb_estimate_id text,
  add column qb_estimate_number text;
