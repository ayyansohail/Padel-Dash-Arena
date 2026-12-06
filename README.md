# Padel Dash & Arena backend

Express and PostgreSQL backend for local development. Customers can manage their reservations and review completed bookings. Authorized staff can view the arena schedule, book walk-ins, settle cash payments, and complete bookings.

## Local setup

Use Node.js 22+ and PostgreSQL 16+ with the `btree_gist` extension available. From this directory, create an empty database and apply the schema, migrations, and demo seed:

```sh
npm ci
createdb -h 127.0.0.1 -U postgres padel_dash
psql -h 127.0.0.1 -U postgres -d padel_dash -v ON_ERROR_STOP=1 -f schema.sql -f migrations/001_customer_sessions.sql -f migrations/002_customer_booking_cancellation.sql -f migrations/003_staff_cash_workflow.sql -f migrations/004_verified_reviews.sql -f migrations/005_cancelled_booking_cleanup.sql -f seed.sql
```

For an existing database, apply only the migrations you have yet to run, in numeric order. If verified reviews are already set up, apply `migrations/005_cancelled_booking_cleanup.sql`.

### Demo data

The seed includes Padel Courts 1–4, the futsal arena, the indoor cricket pitch, the tennis court, sample equipment, and two demo coaches. Demo accounts have sign-in disabled. Use a separately provisioned FrontDesk account to open the staff schedule.

On the first seed run, select the next Karachi operating date in the staff schedule to see a guest walk-in at 18:00 on Padel Court 3 with cash pending, and a confirmed WhatsApp booking at 23:30 on Padel Court 4 with cash paid. The court explorer shows one verified review for each of those courts from earlier completed bookings.

Rerunning `seed.sql` keeps existing demo records and adds missing booking examples where the slots are available.

Copy `.env.example` to `.env` and set `DATABASE_URL` for your database. Run `npm start` to serve the API at `http://127.0.0.1:3001`. During frontend development, the Next.js server can proxy `/api` to the local Express server.

## API

| Method | Path | Result |
| --- | --- | --- |
| POST | `/api/auth/register` | Creates a customer account and returns `{ customer }` with HTTP 201 |
| POST | `/api/auth/login` | Validates credentials and returns `{ token, expiresAt, customer }` |
| GET | `/api/courts` | Courts with rates, status, verified ratings, and equipment. Supports an optional `sport` filter |
| GET | `/api/courts/:courtId/availability?operatingDate=YYYY-MM-DD` | Operating hours, court status, and occupied intervals |
| GET | `/api/coaches` | Coach IDs and names, optionally filtered by an upcoming booking slot |
| GET | `/api/bookings` | Lists the signed-in customer's bookings, most recent start time first |
| POST | `/api/bookings` | Requires a valid customer token. Returns a `Reserved` booking and a `Pending` cash payment with HTTP 201 |
| POST | `/api/bookings/:bookingId/cancel` | Cancels an eligible booking owned by the signed-in customer and releases its slot |
| POST | `/api/bookings/:bookingId/review` | Saves one review for a completed booking owned by the signed-in customer |
| POST | `/api/auth/staff/login` | Returns a staff bearer token for a provisioned staff account |
| GET | `/api/staff/schedule?operatingDate=YYYY-MM-DD` | Lists every court with its bookings and their payment statuses for the selected operating date |
| PATCH | `/api/staff/courts/:courtId/status` | Marks a court as under maintenance or reopens it |
| POST | `/api/staff/bookings/walk-in` | Creates a walk-in reservation with a pending cash payment |
| POST | `/api/staff/bookings/:bookingId/complete` | Marks a confirmed booking as completed after its end time |
| DELETE | `/api/staff/bookings/:bookingId` | Removes an eligible cancelled booking and its pending payment |
| GET | `/api/staff/payments/cash/pending` | Lists cash payments still pending on reserved bookings |
| POST | `/api/staff/payments/:paymentId/mark-cash-paid` | Records cash received and confirms the reservation |

### Explore courts

Use `GET /api/courts?sport=Padel` to filter by sport. The filter accepts `Padel`, `Futsal`, `Cricket` (indoor cricket), or `Tennis`, regardless of case. Omit the filter to list all courts. An unsupported sport returns HTTP 400.

Each court includes numeric `average_rating` and `review_count` from verified reviews on completed bookings. Both are 0 for an unrated court. The `equipment` array contains each item's `equipment_id`, `item_name`, `stock_qty`, `is_included`, and `rental_rate` as a PKR decimal string. A court without equipment returns an empty array.

### Register and sign in

Send `fullName`, `email`, `phone`, and `password` to register. Use a Pakistani phone number in `+92` format with 10 digits after the country code and a password of 15–128 characters. A duplicate email or phone receives HTTP 409. Emails are matched case-insensitively.

Then send `email` and `password` to log in. The customer response contains `customerId`, `fullName`, `email`, and `phone`. Send the returned token as `Authorization: Bearer <token>` on all booking requests. Tokens expire after 24 hours. A missing, invalid, or expired token receives HTTP 401.

### Create a booking

Send the following JSON with the authorization header. Replace the example operating date with a future date. The server gets the customer ID from the session.

```json
{
  "courtId": 1,
  "operatingDate": "2027-01-15",
  "startTime": "23:30",
  "durationMinutes": 90,
  "paymentMethod": "Cash"
}
```

`operatingDate` is the Karachi calendar date the arena **opens**. Times from 00:00 through 03:59 belong to the following calendar date, and a booking may end at 04:00 exactly. Supported durations are 60, 90, and 120 minutes. The optional `coachId` must identify a staff coach.

MVP checkout is cash-only. Send `"paymentMethod": "Cash"` or omit the field to use Cash. Card and App Wallet requests return HTTP 400 with `payment_method_not_supported` before a reservation is created. The booking is `Reserved` with a `Pending` cash payment until staff record payment at the desk, which confirms the reservation.

To populate the coach selector for a slot, call `GET /api/coaches?operatingDate=2027-01-15&startTime=23:30&durationMinutes=90`, using your selected future operating date. It returns an array of `{ coach_id, full_name }` for coaches with no overlapping bookings on any court. Send the chosen `coach_id` as `coachId` when booking, or omit it to book without a coach. PostgreSQL checks for conflicts again when creating the booking. If someone books the coach first, the booking returns HTTP 409 with `coach_conflict`.

Omit all three query parameters to view the full roster. An incomplete, invalid, past, or out-of-hours slot returns HTTP 400.

The database calculates the price from the court rate and duration. Monetary values are decimal strings in PKR. Availability is a snapshot. PostgreSQL enforces conflicts when the booking is inserted, so a competing request receives HTTP 409. Back-to-back slots are allowed, and cancelled bookings release their slots. Reserved bookings continue to hold their slot until their status changes.

### My Bookings and cancellation

`GET /api/bookings` returns a JSON array with each booking's court, coach, operating date, times, status, total, payment details, and `can_cancel` flag. The list includes cancelled bookings for reference. Each entry also includes `can_review` and a `review` object when a review has been submitted.

Self-service cancellation is available for future `Reserved` bookings with a `Pending` payment. Send an empty POST to the cancel endpoint. A successful response contains `booking_id`, `status: "Cancelled"`, and `can_cancel: false`. The slot becomes available immediately. An unknown booking or a booking owned by another customer returns HTTP 404. An owned booking that is ineligible, including one already cancelled, returns HTTP 409.

### Staff cash desk

Create a staff account from the terminal with database access. For example, in PowerShell 7:

```powershell
Read-Host "Staff password" -MaskInput | npm.cmd run staff:create -- "Front Desk" desk@example.test "+923000000222" FrontDesk
```

The command reads the password from standard input. It accepts the roles `Admin`, `FrontDesk`, and `Coach`. `Admin` and `FrontDesk` can use the cash desk. Send `email` and `password` to the staff login endpoint, then use the returned token as `Authorization: Bearer <token>` on staff requests. An authenticated account without cash desk access receives HTTP 403.

The staff schedule returns `operating_date`, `opens_at`, `closes_at`, and a `courts` array. It follows the Karachi operating day from 07:00 to 04:00 the next morning. Every court appears with a `bookings` array, which includes cancelled reservations for reference. Each entry includes its times, booking status and source, customer or guest name, and `payment` with its ID, method, and status. Bookings without an attached payment have `payment: null`. An invalid or missing operating date returns HTTP 400.

An `Admin` or `FrontDesk` account can send `{"status":"Maintenance"}` to the court status endpoint to block new online and walk-in bookings. The court stays on the schedule with its existing bookings. Requests to book it return HTTP 409 with `court_unavailable`. Send `{"status":"Active"}` to reopen it. Normal booking conflict checks still apply.

To create a walk-in, send `courtId`, `durationMinutes`, and either `customerId` or `guestName` with an optional `guestPhone` in `+92` format. You can optionally include `coachId`. Supply both `operatingDate` and `startTime` for a future reservation, or omit both to start immediately during arena hours. The response includes the pending cash payment ID. Court and coach conflicts receive HTTP 409.

The pending cash list includes reservations made online and at the desk. After receiving cash, POST to the payment's `mark-cash-paid` endpoint with an empty body. A successful settlement returns `payment_status: "Paid"`, `booking_status: "Confirmed"`, the payment date, and the staff ID that recorded it. Retrying a settled payment preserves the original receipt. Non-cash payments and cancelled bookings receive HTTP 409.

Admin and FrontDesk staff can delete a cancelled booking with a pending payment or without a payment record. The database removes the eligible booking and any pending payment together, and the endpoint returns HTTP 204. A paid payment or another linked record, such as a review, blocks the deletion and returns HTTP 409. An unknown booking returns HTTP 404.

### Verified reviews

An `Admin` or `FrontDesk` staff account can complete a confirmed booking after it ends by sending an empty POST to its `complete` endpoint. The response includes `booking_id` and `status: "Completed"`.

The customer who owns that booking can then POST an integer `rating` from 1 to 5 and an optional `comment` of up to 1,000 characters to its `review` endpoint. A successful submission returns the saved review with HTTP 201 and appears under My Bookings. A booking owned by another customer or an unknown booking returns HTTP 404. An incomplete booking or a duplicate submission returns HTTP 409. Reviews from completed bookings contribute to the court ratings summary.

## Integration test

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database where your role can create schemas and install `btree_gist`, then run `npm test`. The test creates and removes an isolated schema. It covers customer booking and cancellation, overnight dates, staff permissions, the staff schedule, walk-ins, cash settlement, verified reviews, and cancelled booking cleanup.
