-- A bank payment can prove an invoice that was marked paid by hand (or came
-- from Zoho as paid). The hand-made payment it stands in for is kept here as
-- JSON [{ paise, paid_on, note, created_by }], so unmatching puts it back.
ALTER TABLE invoice_payments ADD COLUMN replaced TEXT;
