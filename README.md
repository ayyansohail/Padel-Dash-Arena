# Padel Dash & Arena backend

Express and PostgreSQL backend for local development. Customers can register, sign in, browse courts and availability, create bookings, and manage their own reservations.

## Local setup

Use Node.js 22+ and PostgreSQL 16+ with the `btree_gist` extension available. From this directory, create an empty database and apply the schema, migrations, and sample courts once:

```sh
npm ci
createdb -h 127.0.0.1 -U postgres padel_dash
psql -h 127.0.0.1 -U postgres -d padel_dash -v ON_ERROR_STOP=1 -f schema.sql -f migrations/001_customer_sessions.sql -f migrations/002_customer_booking_cancellation.sql -f seed.sql
```

For an existing database, apply only the migrations you have yet to run, in numeric order. If sign-in is already set up, apply `migrations/002_customer_booking_cancellation.sql`. The old seeded demo account has login disabled.

Copy `.env.example` to `.env` and set `DATABASE_URL` for your database. Run `npm start` to serve the API at `http://127.0.0.1:3001`. During frontend development, the Next.js server can proxy `/api` to the local Express server.

## API

| Method | Path | Result |
| --- | --- | --- |
| POST | `/api/auth/register` | Creates a customer account and returns `{ customer }` with HTTP 201 |
| POST | `/api/auth/login` | Validates credentials and returns `{ token, expiresAt, customer }` |
| GET | `/api/courts` | Courts with hourly PKR rates and maintenance status |
| GET | `/api/courts/:courtId/availability?operatingDate=YYYY-MM-DD` | Operating hours, court status, and occupied intervals |
| GET | `/api/bookings` | Lists the signed-in customer's bookings, most recent start time first |
| POST | `/api/bookings` | Requires a valid customer token. Returns a `Reserved` booking and a `Pending` payment with HTTP 201 |
| POST | `/api/bookings/:bookingId/cancel` | Cancels an eligible booking owned by the signed-in customer and releases its slot |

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

`operatingDate` is the Karachi calendar date the arena **opens**. Times from 00:00 through 03:59 belong to the following calendar date, and a booking may end at 04:00 exactly. Supported durations are 60, 90, and 120 minutes. The optional `coachId` must identify a staff coach. The default payment method is Cash. Card and App Wallet can be recorded as pending methods for development.

The database calculates the price from the court rate and duration. Monetary values are decimal strings in PKR. Availability is a snapshot. PostgreSQL enforces conflicts when the booking is inserted, so a competing request receives HTTP 409. Back-to-back slots are allowed, and cancelled bookings release their slots. Reserved bookings continue to hold their slot until their status changes.

### My Bookings and cancellation

`GET /api/bookings` returns a JSON array with each booking's court, coach, operating date, times, status, total, payment details, and `can_cancel` flag. The list includes cancelled bookings for reference.

Self-service cancellation is available for future `Reserved` bookings with a `Pending` payment. Send an empty POST to the cancel endpoint. A successful response contains `booking_id`, `status: "Cancelled"`, and `can_cancel: false`. The slot becomes available immediately. An unknown booking or a booking owned by another customer returns HTTP 404. An owned booking that is ineligible, including one already cancelled, returns HTTP 409.

## Integration test

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database where your role can create schemas and install `btree_gist`, then run `npm test`. The test creates and removes an isolated schema. It checks registration, login, ownership, expired sessions, overnight dates, booking and payment conflicts, cancellation eligibility, and slot reuse.
