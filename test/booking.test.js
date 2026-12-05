import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';

const connectionString = process.env.TEST_DATABASE_URL;

test('customer authentication, overnight booking, concurrent conflicts, and payment atomicity', {
    skip: connectionString ? false : 'Set TEST_DATABASE_URL to run the PostgreSQL integration test.',
}, async (t) => {
    const namespace = 'booking_test_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + namespace + ',public' });
    let server;
    t.after(async () => {
        if (server?.listening) {
            await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
        await pool.end();
        try {
            await admin.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
        } finally {
            await admin.end();
        }
    });

    await admin.query('CREATE SCHEMA ' + namespace);
    await pool.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../migrations/001_customer_sessions.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../seed.sql', import.meta.url), 'utf8'));

    server = createApp({ pool }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    const operatingDate = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const post = (path, fields, token) => fetch(baseUrl + path, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify(fields),
    });

    const credentials = {
        fullName: 'Jamie Test',
        email: 'Jamie@example.test',
        phone: '+923000000101',
        password: 'correct horse battery staple',
    };
    const registration = await post('/api/auth/register', {
        ...credentials, userType: 'Staff', staffRole: 'Admin',
    });
    assert.equal(registration.status, 201);
    const { customer } = await registration.json();
    assert.equal(customer.email, 'jamie@example.test');
    const { rows: accounts } = await pool.query(`
        SELECT user_type, staff_role, password_hash FROM user_account WHERE user_id = $1
    `, [customer.customerId]);
    assert.equal(accounts[0].user_type, 'Customer');
    assert.equal(accounts[0].staff_role, null);
    assert.match(accounts[0].password_hash, /^scrypt:v1:/);

    assert.equal((await post('/api/auth/register', { ...credentials, phone: '+923000000102' })).status, 409);
    assert.equal((await post('/api/auth/register', { ...credentials, email: 'duplicate@example.test' })).status, 409);
    assert.equal((await post('/api/auth/register', { ...credentials, password: 'too short' })).status, 400);

    const otherRegistration = await post('/api/auth/register', {
        ...credentials, email: 'other@example.test', phone: '+923000000103',
    });
    assert.equal(otherRegistration.status, 201);
    const { customer: otherCustomer } = await otherRegistration.json();

    const loginFailure = await post('/api/auth/login', { ...credentials, password: 'some other password' });
    const unknownLogin = await post('/api/auth/login', { ...credentials, email: 'unknown@example.test' });
    assert.equal(loginFailure.status, 401);
    assert.equal(unknownLogin.status, 401);
    assert.deepEqual(await loginFailure.json(), await unknownLogin.json());
    const login = await post('/api/auth/login', credentials);
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('cache-control'), 'no-store');
    const { token, expiresAt, customer: signedInCustomer } = await login.json();
    assert.equal(signedInCustomer.customerId, customer.customerId);
    assert.match(token, /^[a-zA-Z0-9_-]{43}$/);
    assert.ok(Date.parse(expiresAt) > Date.now());

    const postBooking = (fields = {}, sessionToken = token) => post('/api/bookings', {
        courtId: 1, operatingDate, startTime: '23:30', durationMinutes: 90, ...fields,
    }, sessionToken);
    assert.equal((await postBooking({}, null)).status, 401);
    assert.equal((await postBooking({}, 'x'.repeat(43))).status, 401);

    const overnight = await postBooking({ customerId: otherCustomer.customerId });
    const booking = await overnight.json();
    assert.equal(overnight.status, 201, JSON.stringify(booking));
    assert.equal(booking.customer_id, customer.customerId);
    const { rows: persistedBookings } = await pool.query(
        'SELECT customer_id FROM booking WHERE booking_id = $1', [booking.booking_id],
    );
    assert.equal(persistedBookings[0].customer_id, customer.customerId);
    assert.equal(booking.operating_date, operatingDate);
    assert.equal(Date.parse(booking.starts_at), Date.parse(operatingDate + 'T23:30:00+05:00'));
    assert.equal(Date.parse(booking.ends_at) - Date.parse(booking.starts_at), 90 * 60 * 1000);
    assert.equal(booking.total_amount, '9000.00');
    assert.equal(booking.payment.amount, '9000.00');
    assert.equal(booking.payment.payment_status, 'Pending');

    const availability = await fetch(baseUrl + '/api/courts/1/availability?operatingDate=' + operatingDate);
    assert.equal(availability.status, 200);
    const { occupied } = await availability.json();
    assert.equal(occupied.length, 1);
    assert.equal(Date.parse(occupied[0].ends_at), Date.parse(booking.ends_at));
    assert.equal((await postBooking({ startTime: '00:30' })).status, 409);
    assert.equal((await postBooking({ startTime: '01:00', durationMinutes: 60 })).status, 201);
    assert.equal((await postBooking({ startTime: '03:30', durationMinutes: 60 })).status, 400);
    assert.equal((await postBooking({ startTime: '03:00', durationMinutes: 60 })).status, 201);
    assert.equal((await postBooking({ operatingDate: '2099-02-30' })).status, 400);

    const simultaneous = await Promise.all([
        postBooking({ courtId: 2 }),
        postBooking({ courtId: 2, startTime: '00:00', durationMinutes: 60 }),
    ]);
    assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await simultaneous.find((response) => response.status === 409).json()).code, 'slot_conflict');
    const winner = await simultaneous.find((response) => response.status === 201).json();
    const { rows: counts } = await pool.query(`
        SELECT count(*)::integer AS bookings, count(p.payment_id)::integer AS payments
        FROM booking b LEFT JOIN payment p USING (booking_id) WHERE court_id = 2
    `);
    assert.deepEqual(counts[0], { bookings: 1, payments: 1 });

    await pool.query("UPDATE booking SET status = 'Cancelled' WHERE booking_id = $1", [winner.booking_id]);
    assert.equal((await postBooking({ courtId: 2 })).status, 201);
    await pool.query(
        "UPDATE payment SET payment_status = 'Paid', payment_date = CURRENT_DATE WHERE payment_id = $1",
        [booking.payment.payment_id],
    );
    const paid = await pool.query('SELECT status FROM booking WHERE booking_id = $1', [booking.booking_id]);
    assert.equal(paid.rows[0].status, 'Confirmed');

    await assert.rejects(
        pool.query(
            "CALL sp_create_booking_with_payment($1, 3, NULL, $2, '23:30', 90, 'Invalid', 'Online', NULL)",
            [customer.customerId, operatingDate],
        ),
        { code: '23514' },
    );
    const rolledBack = await pool.query('SELECT 1 FROM booking WHERE court_id = 3');
    assert.equal(rolledBack.rowCount, 0);

    await pool.query('UPDATE customer_session SET expires_at = now() WHERE customer_id = $1', [customer.customerId]);
    assert.equal((await postBooking()).status, 401);
});
