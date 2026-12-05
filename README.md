# Padel Dash & Arena backend

Express and PostgreSQL backend for local development. Customers can register, sign in, browse courts and availability, and create a booking with a pending payment.

## Local setup

Use Node.js 22+ and PostgreSQL 16+ with the `btree_gist` extension available. From this directory, create an empty database and apply the schema, migration, and sample courts once:

```sh
npm ci
createdb -h 127.0.0.1 -U postgres padel_dash
psql -h 127.0.0.1 -U postgres -d padel_dash -v ON_ERROR_STOP=1 -f schema.sql -f migrations/001_customer_sessions.sql -f seed.sql
```

For a database that already has the initial schema, apply only `migrations/001_customer_sessions.sql`. It retains existing accounts and bookings. The old seeded demo account has login disabled.

Copy `.env.example` to `.env` and set `DATABASE_URL` for your database. Run `npm start` to serve the API at `http://127.0.0.1:3001`. During frontend development, the Next.js server can proxy `/api` to the local Express server.

## API

| Method | Path | Result |
| --- | --- | --- |
| POST | `/api/auth/register` | Creates a customer account and returns `{ customer }` with HTTP 201 |
| POST | `/api/auth/login` | Validates credentials and returns `{ token, expiresAt, customer }` |
| GET | `/api/courts` | Courts with hourly PKR rates and maintenance status |
| GET | `/api/courts/:courtId/availability?operatingDate=YYYY-MM-DD` | Operating hours, court status, and occupied intervals |
| POST | `/api/bookings` | Requires a valid customer token. Returns a `Reserved` booking and a `Pending` payment with HTTP 201 |

### Register and sign in

Send `fullName`, `email`, `phone`, and `password` to register. Use a Pakistani phone number in `+92` format with 10 digits after the country code and a password of 15–128 characters. A duplicate email or phone receives HTTP 409. Emails are matched case-insensitively.

Then send `email` and `password` to log in. The customer response contains `customerId`, `fullName`, `email`, and `phone`. Send the returned token as `Authorization: Bearer <token>` when creating a booking. Tokens expire after 24 hours. A missing, invalid, or expired token receives HTTP 401.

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

## Integration test

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database where your role can create schemas and install `btree_gist`, then run `npm test`. The test creates and removes an isolated schema. It checks registration, login, booking ownership, expired sessions, overnight dates, concurrent requests, and payment rollback.
