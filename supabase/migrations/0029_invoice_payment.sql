-- QuickBooks invoices wait off the production board until the customer has
-- paid something (any payment, a deposit included). `awaiting_payment`
-- holds an imported order back; it's cleared when QuickBooks reports a
-- payment on the invoice, or by a manager choosing "Show on board" for a
-- customer trusted to pay later. Defaults to false, so every existing order
-- and every non-QuickBooks order stays exactly where it is.
--
-- invoice_total / invoice_balance mirror the invoice's TotalAmt and Balance
-- (refreshed on each QuickBooks update) so the dashboard can show what's
-- still due without calling QuickBooks. Null for orders with no invoice.
alter table orders add column awaiting_payment boolean not null default false;
alter table orders add column invoice_total numeric(12, 3);
alter table orders add column invoice_balance numeric(12, 3);

create index orders_awaiting_payment_idx on orders (awaiting_payment) where awaiting_payment;
