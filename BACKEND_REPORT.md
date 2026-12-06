## 7. Backend implementation and screen-to-SQL mapping

The backend uses Node.js, Express, and `node-postgres` to execute parameterized SQL against PostgreSQL 16. Customer endpoints derive booking ownership from the authenticated session. Staff endpoints check the account’s role before allowing schedule management, cash settlement, or booking cleanup. Checkout accepts cash only for the MVP. [Submitted backend source](https://github.com/ayyansohail/Padel-Dash-Arena/tree/077c25ae98b5788c2ed3d3b7397b9c0ee903c0c0)

### Screen-to-SQL CRUD mapping

| Screen | Action and API endpoint | CRUD | SQL operation |
|---|---|---|---|
| Arena Explorer | Browse courts and filter by sport through `GET /api/courts` | Read | Selects from `facility_court`, joins `vw_court_ratings_summary`, and aggregates the equipment assigned to each court. An optional parameter filters `sport_type`. |
| Auth Portal | Register through `POST /api/auth/register` | Create | Inserts a `Customer` into `user_account` with a hashed password. Unique constraints prevent duplicate email addresses and phone numbers. |
| Auth Portal | Sign in through `POST /api/auth/login` or `POST /api/auth/staff/login` | Read, Create | Looks up the account by email and account type. After password verification, inserts a token hash and expiry into `account_session`. |
| Interactive Slot Booker | Check court and coach availability through `GET /api/courts/:courtId/availability` and `GET /api/coaches` | Read | Uses `arena_hours` to find bookings that overlap the selected operating day. The coach query excludes coaches with overlapping bookings on any court. |
| Interactive Slot Booker | Reserve a court through `POST /api/bookings` | Create | Calls `sp_create_booking_with_payment`. PostgreSQL calculates the PKR total from the court rate and duration, then inserts a `Reserved` booking and its `Pending` cash payment in one transaction. |
| Customer Match Pass | View bookings through `GET /api/bookings` | Read | Joins bookings with court, coach, payment, and review details and filters by the signed-in customer’s ID. |
| Customer Match Pass | Cancel or review a booking through `POST /api/bookings/:bookingId/cancel` or `POST /api/bookings/:bookingId/review` | Update, Create | Cancellation updates an owned future reservation with a pending payment to `Cancelled`. `fn_submit_verified_review` inserts a review only for an owned, completed booking. A unique constraint on `review_rating.booking_id` enforces one review per booking. |
| Staff and WhatsApp Desk | View the schedule and cash ledger through `GET /api/staff/schedule` and `GET /api/staff/payments/cash/pending` | Read | Joins bookings and payment statuses across all courts for the selected date. The ledger reads from `vw_pending_cash_payments`. |
| Staff and WhatsApp Desk | Create a concierge booking through `POST /api/staff/bookings/walk-in` | Create | Calls `sp_create_reservation` to insert a booking with source `WhatsApp/Walk-in` and a pending cash payment. Staff can book for a registered customer or a guest. |
| Staff and WhatsApp Desk | Settle cash, toggle maintenance, or complete a booking | Update | `fn_settle_cash_payment` records payment. The maintenance endpoint updates `facility_court.status`. `fn_complete_booking` marks a confirmed booking `Completed` after its end time. |
| Staff and WhatsApp Desk | Clean up through `DELETE /api/staff/bookings/:bookingId` | Delete | `fn_delete_cancelled_booking` removes an eligible cancelled booking and any pending payment together. A paid payment or a linked review blocks deletion. |

### Preventing double bookings

The arena operates from 07:00 to 04:00 the next morning in Karachi time. Bookings store timezone-aware start and end timestamps, so the same overlap check covers daytime and overnight reservations. PostgreSQL enforces the rule with a GiST exclusion constraint.

```sql
CONSTRAINT booking_court_no_overlap EXCLUDE USING gist (
    court_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
) WHERE (status <> 'Cancelled')
```

For the same court, two bookings covered by the constraint cannot have overlapping time ranges. The half-open range `[)` allows a booking to start exactly when another ends. Cancellation releases the slot. A second exclusion constraint applies the same rule to assigned coaches across all courts. When two requests compete for an overlapping slot, PostgreSQL enforces the constraint during the write, and the API reports the conflict with HTTP `409`. [Booking constraints in the submission schema](https://github.com/ayyansohail/Padel-Dash-Arena/blob/077c25ae98b5788c2ed3d3b7397b9c0ee903c0c0/submission.sql#L52-L78)

### Confirming a booking when cash is received

When authorized staff record cash received, `fn_settle_cash_payment` locks the payment and booking rows and updates the payment to `Paid`. It also records the payment date and the staff member who received it. The `trg_sync_booking_on_payment` trigger fires after the payment status update. On a transition from `Pending` to `Paid`, its function changes the associated booking from `Reserved` to `Confirmed`. Both changes commit in the same transaction. A retry returns the stored receipt. [Cash settlement function](https://github.com/ayyansohail/Padel-Dash-Arena/blob/077c25ae98b5788c2ed3d3b7397b9c0ee903c0c0/submission.sql#L423-L460)

### PostgreSQL 16 verification

A fresh **PostgreSQL 16.16** database was initialized using `submission.sql` followed by `seed.sql`. It contained seven courts, 11 equipment records, two coaches, four bookings with four matching payments, and two verified reviews. **All nine backend integration tests passed against the bundled schema, with zero failures and zero skips.**

The tests verified that competing booking requests produced one HTTP `201` and one HTTP `409`, and that cancellation made the slot available again. The cash workflow verified `Reserved` → `Confirmed` → `Completed`, followed by a successful customer review. The test first checked that early completion was rejected, then moved the test booking into the past to exercise the completion endpoint. Concurrent review submissions saved one review, and cancelled-booking cleanup preserved paid receipts. [Integration test source](https://github.com/ayyansohail/Padel-Dash-Arena/blob/077c25ae98b5788c2ed3d3b7397b9c0ee903c0c0/test/booking.test.js)

The screen names and submission requirements follow the *Padel Dash & Arena — PostgreSQL Full-Stack MVP Blueprint*, pages 3–7.
