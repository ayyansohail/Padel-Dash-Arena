# Padel Dash & Arena backend

Express and PostgreSQL backend for local development. The first slice covers court discovery, daily availability, and booking creation with a pending payment.

## Local setup

Use Node.js 22+ and PostgreSQL 16+ with the `btree_gist` extension available. From this directory, create an empty database and apply the schema and demo seed once:

```sh
npm ci
createdb -h 127.0.0.1 -U postgres padel_dash
psql -h 127.0.0.1 -U postgres -d padel_dash -v ON_ERROR_STOP=1 -f schema.sql -f seed.sql
```

Copy `.env.example` to `.env` and set `DATABASE_URL` for your database. A fresh seed creates customer ID 1. Run `npm start` to serve the API at `http://127.0.0.1:3001`.

The server uses the configured demo customer for every booking and binds to loopback. Customer authentication, staff routes, and live payment processing are still pending. Keep this demo API local. During frontend development, the Next.js server can proxy `/api` to the local Express server.

## API

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/courts` | Courts with hourly PKR rates and maintenance status |
| GET | `/api/courts/:courtId/availability?operatingDate=YYYY-MM-DD` | Operating hours, court status, and occupied intervals |
| POST | `/api/bookings` | Creates a `Reserved` booking and a `Pending` payment, returning both with HTTP 201 |

Send the following JSON to create a booking. Replace the example operating date with a future date.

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

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database where your role can create schemas and install `btree_gist`, then run `npm test`. The test creates and removes an isolated schema. It checks overnight dates, operating hours, adjacent slots, concurrent requests, cancellation reuse, payment confirmation, and rollback when payment creation fails.
