import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';

const connectionString = process.env.TEST_DATABASE_URL;

test('authenticated bookings, cancellation, staff cash payments, and verified reviews', {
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
    await pool.query(await readFile(new URL('../migrations/002_customer_booking_cancellation.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../migrations/003_staff_cash_workflow.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../migrations/004_verified_reviews.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../migrations/005_cancelled_booking_cleanup.sql', import.meta.url), 'utf8'));
    const seed = await readFile(new URL('../seed.sql', import.meta.url), 'utf8');
    await pool.query(seed);

    await t.test('demo seed creates pending, paid, and reviewed reservations without duplicating them', async () => {
        const getDemoBookings = async () => (await pool.query(`
            SELECT c.court_name, b.booking_id, b.booking_source, b.status,
                   b.starts_at, b.ends_at, b.customer_id, b.walk_in_name, b.total_amount,
                   p.amount, p.payment_method, p.payment_status, p.payment_date, r.rating,
                   cash.payment_id IS NOT NULL AS in_cash_ledger
            FROM booking b
            JOIN facility_court c USING (court_id)
            JOIN user_account desk ON desk.user_id = b.created_by_staff_id
            JOIN payment p USING (booking_id)
            LEFT JOIN review_rating r USING (booking_id)
            LEFT JOIN vw_pending_cash_payments cash USING (booking_id)
            WHERE desk.email = 'demo-front-desk@example.test'
            ORDER BY c.court_name, b.starts_at
        `)).rows;

        const seeded = await getDemoBookings();
        assert.equal(seeded.length, 4);
        assert.ok(seeded.every((entry) => entry.booking_source === 'WhatsApp/Walk-in'
            && entry.payment_method === 'Cash' && entry.amount === entry.total_amount));

        const pending = seeded.find((entry) => entry.status === 'Reserved');
        assert.equal(pending.court_name, 'Padel Court 3');
        assert.equal(pending.customer_id, null);
        assert.equal(pending.walk_in_name, 'Demo Walk-in Guest');
        assert.equal(pending.payment_status, 'Pending');
        assert.equal(pending.payment_date, null);
        assert.equal(pending.in_cash_ledger, true);
        assert.ok(pending.starts_at.getTime() > Date.now());

        const confirmed = seeded.find((entry) => entry.status === 'Confirmed');
        assert.equal(confirmed.court_name, 'Padel Court 4');
        assert.ok(confirmed.customer_id);
        assert.equal(confirmed.payment_status, 'Paid');
        assert.ok(confirmed.payment_date);
        assert.ok(confirmed.starts_at.getTime() > Date.now());
        assert.equal(confirmed.ends_at - confirmed.starts_at, 90 * 60 * 1000);

        const completed = seeded.filter((entry) => entry.status === 'Completed');
        assert.deepEqual(completed.map((entry) => entry.rating), [5, 4]);
        assert.ok(completed.every((entry) => entry.customer_id && entry.ends_at.getTime() < Date.now()
            && entry.payment_status === 'Paid'));
        assert.equal(seeded.filter((entry) => entry.in_cash_ledger).length, 1);

        await pool.query(seed);
        assert.deepEqual(await getDemoBookings(), seeded);
    });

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

    const otherCredentials = {
        ...credentials, email: 'other@example.test', phone: '+923000000103',
    };
    const otherRegistration = await post('/api/auth/register', otherCredentials);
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
    const otherLogin = await post('/api/auth/login', otherCredentials);
    assert.equal(otherLogin.status, 200);
    const { token: otherToken } = await otherLogin.json();

    const postBooking = (fields = {}, sessionToken = token) => post('/api/bookings', {
        courtId: 1, operatingDate, startTime: '23:30', durationMinutes: 90, ...fields,
    }, sessionToken);
    const cancel = (bookingId, sessionToken = token) => post(
        '/api/bookings/' + bookingId + '/cancel', {}, sessionToken,
    );
    const list = async (sessionToken) => {
        const response = await fetch(baseUrl + '/api/bookings', {
            headers: { Authorization: 'Bearer ' + sessionToken },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
    };
    const markPaid = (paymentId) => pool.query(
        "UPDATE payment SET payment_status = 'Paid', payment_date = CURRENT_DATE WHERE payment_id = $1",
        [paymentId],
    );
    assert.equal((await postBooking({}, null)).status, 401);
    assert.equal((await postBooking({}, 'x'.repeat(43))).status, 401);
    assert.equal((await fetch(baseUrl + '/api/bookings')).status, 401);

    for (const paymentMethod of ['Card', 'App Wallet']) {
        const unsupported = await postBooking({ paymentMethod });
        assert.equal(unsupported.status, 400);
        assert.equal((await unsupported.json()).code, 'payment_method_not_supported');
    }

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
    assert.equal(booking.payment.payment_method, 'Cash');
    assert.equal(booking.payment.payment_status, 'Pending');

    const availability = await fetch(baseUrl + '/api/courts/1/availability?operatingDate=' + operatingDate);
    assert.equal(availability.status, 200);
    const { occupied } = await availability.json();
    assert.equal(occupied.length, 1);
    assert.equal(Date.parse(occupied[0].ends_at), Date.parse(booking.ends_at));
    assert.equal((await postBooking({ startTime: '00:30' })).status, 409);
    assert.equal((await postBooking({ startTime: '01:00', durationMinutes: 60, paymentMethod: 'Cash' })).status, 201);
    assert.equal((await postBooking({ startTime: '03:30', durationMinutes: 60 })).status, 400);
    assert.equal((await postBooking({ startTime: '03:00', durationMinutes: 60 })).status, 201);
    assert.equal((await postBooking({ operatingDate: '2099-02-30' })).status, 400);

    const competingSlots = [{ courtId: 2 }, { courtId: 2, startTime: '00:00', durationMinutes: 60 }];
    const simultaneous = await Promise.all(competingSlots.map((slot) => postBooking(slot)));
    assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await simultaneous.find((response) => response.status === 409).json()).code, 'slot_conflict');
    const winnerIndex = simultaneous.findIndex((response) => response.status === 201);
    const winner = await simultaneous[winnerIndex].json();
    const { rows: counts } = await pool.query(`
        SELECT count(*)::integer AS bookings, count(p.payment_id)::integer AS payments
        FROM booking b LEFT JOIN payment p USING (booking_id) WHERE court_id = 2
    `);
    assert.deepEqual(counts[0], { bookings: 1, payments: 1 });

    const ownBookings = await list(token);
    const listedOvernight = ownBookings.find((entry) => entry.booking_id === booking.booking_id);
    assert.equal(listedOvernight.court_name, 'Padel Court 1');
    assert.equal(listedOvernight.operating_date, operatingDate);
    assert.equal(listedOvernight.payment.payment_status, 'Pending');
    assert.equal(listedOvernight.can_cancel, true);
    assert.deepEqual(await list(otherToken), []);
    assert.equal((await cancel(winner.booking_id, null)).status, 401);
    assert.equal((await cancel('invalid')).status, 400);
    const forbidden = await cancel(winner.booking_id, otherToken);
    const missing = await cancel(2_147_483_647);
    assert.equal(forbidden.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(await forbidden.json(), await missing.json());

    const cancelled = await cancel(winner.booking_id);
    assert.equal(cancelled.status, 200);
    assert.deepEqual(await cancelled.json(), {
        booking_id: winner.booking_id, status: 'Cancelled', can_cancel: false,
    });
    assert.equal((await cancel(winner.booking_id)).status, 409);
    await assert.rejects(markPaid(winner.payment.payment_id), { code: 'P2005' });

    const freed = await fetch(baseUrl + '/api/courts/2/availability?operatingDate=' + operatingDate);
    assert.deepEqual((await freed.json()).occupied, []);
    const rebooked = await postBooking(competingSlots[winnerIndex], otherToken);
    assert.equal(rebooked.status, 201);
    const replacement = await rebooked.json();
    assert.equal(replacement.starts_at, winner.starts_at);
    const updatedBookings = await list(token);
    assert.equal(updatedBookings.some((entry) => entry.booking_id === replacement.booking_id), false);
    const cancelledHistory = updatedBookings.find((entry) => entry.booking_id === winner.booking_id);
    assert.equal(cancelledHistory.status, 'Cancelled');
    assert.equal(cancelledHistory.payment.payment_status, 'Pending');
    assert.equal(cancelledHistory.can_cancel, false);
    assert.deepEqual((await list(otherToken)).map((entry) => entry.booking_id), [replacement.booking_id]);

    await markPaid(booking.payment.payment_id);
    const paid = await pool.query('SELECT status FROM booking WHERE booking_id = $1', [booking.booking_id]);
    assert.equal(paid.rows[0].status, 'Confirmed');
    assert.equal((await cancel(booking.booking_id)).status, 409);
    assert.equal((await list(token)).find((entry) => entry.booking_id === booking.booking_id).can_cancel, false);

    const { rows: [historical] } = await pool.query(`
        WITH past AS (
            INSERT INTO booking (customer_id, court_id, starts_at, ends_at, total_amount)
            SELECT $1, 4, lower(hours), lower(hours) + interval '60 minutes', 4000
            FROM arena_hours(current_date - 3) AS hours
            RETURNING booking_id
        )
        INSERT INTO payment (booking_id, amount, payment_method)
        SELECT booking_id, 4000, 'Cash' FROM past
        RETURNING booking_id
    `, [customer.customerId]);
    assert.equal((await cancel(historical.booking_id)).status, 409);
    assert.equal((await list(token)).find((entry) => entry.booking_id === historical.booking_id).can_cancel, false);

    const raceBookingResponse = await postBooking({ courtId: 5 });
    assert.equal(raceBookingResponse.status, 201);
    const raceBooking = await raceBookingResponse.json();
    const [raceCancellation, paymentWon] = await Promise.all([
        cancel(raceBooking.booking_id),
        markPaid(raceBooking.payment.payment_id).then(() => true, (error) => {
            assert.equal(error.code, 'P2005');
            return false;
        }),
    ]);
    assert.equal(raceCancellation.status, paymentWon ? 409 : 200);
    const { rows: [raceState] } = await pool.query(`
        SELECT b.status, p.payment_status FROM booking b JOIN payment p USING (booking_id)
        WHERE b.booking_id = $1
    `, [raceBooking.booking_id]);
    assert.deepEqual(raceState, paymentWon
        ? { status: 'Confirmed', payment_status: 'Paid' }
        : { status: 'Cancelled', payment_status: 'Pending' });

    await assert.rejects(
        pool.query(
            "CALL sp_create_booking_with_payment($1, 3, NULL, $2, '23:30', 90, 'Invalid', 'Online', NULL)",
            [customer.customerId, operatingDate],
        ),
        { code: '23514' },
    );
    const rolledBack = await pool.query('SELECT 1 FROM booking WHERE court_id = 3');
    assert.equal(rolledBack.rowCount, 0);

    await t.test('cash desk access, walk-ins, and settlement', async (staffTest) => {
        const password = 'test staff booking passphrase';
        const passwordHash = await hashPassword(password);
        await pool.query(`
            INSERT INTO user_account (full_name, email, phone, password_hash, user_type, staff_role)
            VALUES ('Test Front Desk', 'desk@example.test', '+923000000201', $1, 'Staff', 'FrontDesk'),
                   ('Test Coach', 'coach@example.test', '+923000000202', $1, 'Staff', 'Coach')
        `, [passwordHash]);
        const staffLogin = (email) => post('/api/auth/staff/login', { email, password });
        const deskLogin = await staffLogin('desk@example.test');
        assert.equal(deskLogin.status, 200);
        const { token: deskToken, staff } = await deskLogin.json();
        assert.equal(staff.staffRole, 'FrontDesk');
        const coachLogin = await staffLogin('coach@example.test');
        assert.equal(coachLogin.status, 200);
        const { token: coachToken } = await coachLogin.json();
        assert.equal((await post('/api/auth/staff/login', credentials)).status, 401);

        const walkIn = (fields = {}, sessionToken = deskToken) => post('/api/staff/bookings/walk-in', {
            courtId: 3, operatingDate, startTime: '01:00', durationMinutes: 90,
            guestName: 'Guest player', guestPhone: '+923000000203', ...fields,
        }, sessionToken);
        const cashPaid = (paymentId, sessionToken = deskToken) => post(
            '/api/staff/payments/' + paymentId + '/mark-cash-paid', {}, sessionToken,
        );
        const schedule = (date, sessionToken = deskToken) => fetch(
            baseUrl + '/api/staff/schedule' + (date ? '?operatingDate=' + date : ''),
            { headers: sessionToken ? { Authorization: 'Bearer ' + sessionToken } : {} },
        );
        const ledger = async () => {
            const response = await fetch(baseUrl + '/api/staff/payments/cash/pending', {
                headers: { Authorization: 'Bearer ' + deskToken },
            });
            assert.equal(response.status, 200);
            return response.json();
        };
        assert.equal((await walkIn({}, null)).status, 401);
        assert.equal((await walkIn({}, token)).status, 403);
        assert.equal((await walkIn({}, coachToken)).status, 403);
        assert.equal((await walkIn({ customerId: customer.customerId })).status, 400);
        assert.equal((await walkIn({ operatingDate: null })).status, 400);

        const walkInResponse = await walkIn({ paymentMethod: 'Card' });
        const visit = await walkInResponse.json();
        assert.equal(walkInResponse.status, 201, JSON.stringify(visit));
        assert.equal(visit.customer_id, null);
        assert.equal(visit.walk_in_name, 'Guest player');
        assert.equal(visit.created_by_staff_id, staff.staffId);
        assert.equal(visit.booking_source, 'WhatsApp/Walk-in');
        assert.equal(visit.status, 'Reserved');
        assert.equal(visit.payment.payment_method, 'Cash');
        assert.equal(visit.payment.payment_status, 'Pending');
        assert.equal(visit.total_amount, '6750.00');
        assert.equal((await postBooking({ courtId: 3, startTime: '01:30' })).status, 409);
        assert.equal((await cancel(visit.booking_id)).status, 404);
        const guestLedgerItem = (await ledger()).find((item) => item.payment_id === visit.payment.payment_id);
        assert.equal(guestLedgerItem.customer_name, 'Guest player');
        assert.equal(guestLedgerItem.customer_phone, '+923000000203');

        assert.equal((await cashPaid(visit.payment.payment_id, token)).status, 403);
        assert.equal((await cashPaid(visit.payment.payment_id, coachToken)).status, 403);
        assert.equal((await cashPaid(2_147_483_647)).status, 404);
        await pool.query("UPDATE user_account SET staff_role = 'Coach' WHERE user_id = $1", [staff.staffId]);
        assert.equal((await cashPaid(visit.payment.payment_id)).status, 403);
        await pool.query("UPDATE user_account SET staff_role = 'FrontDesk' WHERE user_id = $1", [staff.staffId]);

        const settlements = await Promise.all([cashPaid(visit.payment.payment_id), cashPaid(visit.payment.payment_id)]);
        assert.deepEqual(settlements.map((response) => response.status), [200, 200]);
        const [paidFirst, paidRetry] = await Promise.all(settlements.map((response) => response.json()));
        assert.deepEqual(paidFirst, paidRetry);
        assert.equal(paidFirst.payment_status, 'Paid');
        assert.equal(paidFirst.booking_status, 'Confirmed');
        assert.equal(paidFirst.received_by_staff_id, staff.staffId);
        const persistedVisit = await pool.query('SELECT status FROM booking WHERE booking_id = $1', [visit.booking_id]);
        assert.equal(persistedVisit.rows[0].status, 'Confirmed');
        assert.equal((await ledger()).some((item) => item.payment_id === visit.payment.payment_id), false);

        const linkedResponse = await walkIn({
            customerId: customer.customerId, guestName: null, guestPhone: null, startTime: '03:00', durationMinutes: 60,
        });
        assert.equal(linkedResponse.status, 201);
        const linked = await linkedResponse.json();
        assert.equal(linked.customer_id, customer.customerId);
        assert.equal((await cashPaid(linked.payment.payment_id)).status, 200);
        const linkedInList = (await list(token)).find((item) => item.booking_id === linked.booking_id);
        assert.equal(linkedInList.status, 'Confirmed');
        assert.equal(linkedInList.payment.payment_status, 'Paid');

        // Create a legacy card reservation directly because new checkout requests accept only cash.
        const { rows: [{ result: legacyCardBooking }] } = await pool.query(
            "CALL sp_create_booking_with_payment($1, 3, NULL, $2, '23:30', 90, 'Card', 'Online', NULL)",
            [customer.customerId, operatingDate],
        );
        const legacyInList = (await list(token)).find((item) => item.booking_id === legacyCardBooking.booking_id);
        assert.equal(legacyInList.payment.payment_method, 'Card');
        assert.equal((await cashPaid(legacyCardBooking.payment.payment_id)).status, 409);
        assert.equal((await cashPaid(winner.payment.payment_id)).status, 409);

        await staffTest.test('arena schedule includes empty courts, overnight bookings, and payment statuses', async () => {
            assert.equal((await schedule(operatingDate, null)).status, 401);
            assert.equal((await schedule(operatingDate, token)).status, 403);
            assert.equal((await schedule(operatingDate, coachToken)).status, 403);
            assert.equal((await schedule('')).status, 400);
            assert.equal((await schedule('2027-02-30')).status, 400);

            const response = await schedule(operatingDate);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const day = await response.json();
            const nextDate = new Date(Date.parse(operatingDate) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
            assert.equal(day.operating_date, operatingDate);
            assert.equal(Date.parse(day.opens_at), Date.parse(operatingDate + 'T07:00:00+05:00'));
            assert.equal(Date.parse(day.closes_at), Date.parse(nextDate + 'T04:00:00+05:00'));
            assert.deepEqual(day.courts.map((court) => court.court_id), [1, 2, 3, 4, 5, 6, 7]);
            assert.deepEqual(day.courts.find((court) => court.court_id === 4).bookings, []);

            const court2 = day.courts.find((court) => court.court_id === 2);
            const cancelledSlot = court2.bookings.find((entry) => entry.booking_id === winner.booking_id);
            const newSlot = court2.bookings.find((entry) => entry.booking_id === replacement.booking_id);
            assert.equal(cancelledSlot.status, 'Cancelled');
            assert.equal(newSlot.status, 'Reserved');
            assert.equal(newSlot.payment.payment_status, 'Pending');

            const court3 = day.courts.find((court) => court.court_id === 3);
            const paidWalkIn = court3.bookings.find((entry) => entry.booking_id === visit.booking_id);
            assert.equal(Date.parse(paidWalkIn.starts_at), Date.parse(nextDate + 'T01:00:00+05:00'));
            assert.equal(paidWalkIn.status, 'Confirmed');
            assert.equal(paidWalkIn.booking_source, 'WhatsApp/Walk-in');
            assert.equal(paidWalkIn.customer_name, 'Guest player');
            assert.deepEqual(paidWalkIn.payment, {
                payment_id: visit.payment.payment_id, payment_method: 'Cash', payment_status: 'Paid',
            });
            const startTimes = court3.bookings.map((entry) => Date.parse(entry.starts_at));
            assert.deepEqual(startTimes, [...startTimes].sort((a, b) => a - b));

            const followingDay = await schedule(nextDate);
            assert.equal(followingDay.status, 200);
            const nextSchedule = await followingDay.json();
            assert.equal(nextSchedule.courts.length, day.courts.length);
            assert.deepEqual(nextSchedule.courts.flatMap((court) => court.bookings), []);
        });

        await staffTest.test('court maintenance blocks customer and walk-in bookings until reopening', async () => {
            const setStatus = (courtId, status, sessionToken = deskToken) => fetch(
                baseUrl + '/api/staff/courts/' + courtId + '/status', {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(sessionToken ? { Authorization: 'Bearer ' + sessionToken } : {}),
                    },
                    body: JSON.stringify({ status }),
                },
            );
            const courtId = visit.court_id;
            assert.equal((await setStatus(courtId, 'Maintenance', null)).status, 401);
            assert.equal((await setStatus(courtId, 'Maintenance', token)).status, 403);
            assert.equal((await setStatus(courtId, 'Maintenance', coachToken)).status, 403);
            assert.equal((await setStatus('invalid', 'Maintenance')).status, 400);
            assert.equal((await setStatus(courtId, 'Closed')).status, 400);
            assert.equal((await setStatus(2_147_483_647, 'Maintenance')).status, 404);

            const maintenance = await setStatus(courtId, 'Maintenance');
            assert.equal(maintenance.status, 200);
            assert.equal((await maintenance.json()).status, 'Maintenance');
            const availability = await fetch(
                baseUrl + '/api/courts/' + courtId + '/availability?operatingDate=' + operatingDate,
            );
            assert.equal((await availability.json()).status, 'Maintenance');
            const staffSchedule = await (await schedule(operatingDate)).json();
            const court = staffSchedule.courts.find((entry) => entry.court_id === courtId);
            assert.equal(court.status, 'Maintenance');
            const existingBooking = court.bookings.find((entry) => entry.booking_id === visit.booking_id);
            assert.equal(existingBooking.status, 'Confirmed');
            assert.equal(existingBooking.payment.payment_status, 'Paid');

            const onlineRequest = { courtId, startTime: '09:00', durationMinutes: 60 };
            const walkInRequest = { courtId, startTime: '10:00', durationMinutes: 60 };
            for (const response of await Promise.all([postBooking(onlineRequest), walkIn(walkInRequest)])) {
                assert.equal(response.status, 409);
                assert.equal((await response.json()).code, 'court_unavailable');
            }

            const reopened = await setStatus(courtId, 'Active');
            assert.equal(reopened.status, 200);
            assert.equal((await reopened.json()).status, 'Active');
            assert.equal((await postBooking(onlineRequest)).status, 201);
            assert.equal((await walkIn(walkInRequest)).status, 201);
        });

        await staffTest.test('one verified review per completed booking, from its owner', async () => {
            const complete = (bookingId, sessionToken = deskToken) => post(
                '/api/staff/bookings/' + bookingId + '/complete', {}, sessionToken,
            );
            const review = (bookingId, fields = {}, sessionToken = token) => post(
                '/api/bookings/' + bookingId + '/review', { rating: 5, ...fields }, sessionToken,
            );
            assert.equal((await complete(linked.booking_id, token)).status, 403);
            assert.equal((await complete(linked.booking_id, coachToken)).status, 403);
            assert.equal((await complete(linked.booking_id)).status, 409);
            assert.equal((await complete(historical.booking_id)).status, 409);
            assert.equal((await review(linked.booking_id, {}, null)).status, 401);
            assert.equal((await review(linked.booking_id, {}, deskToken)).status, 403);
            assert.equal((await review(linked.booking_id)).status, 409);
            assert.equal((await review(winner.booking_id)).status, 409);
            assert.equal((await review(historical.booking_id)).status, 409);
            assert.equal(linkedInList.can_review, false);

            // Move the already confirmed fixture into the past to test staff completion without waiting.
            await pool.query(`
                UPDATE booking
                SET starts_at = starts_at - interval '7 days', ends_at = ends_at - interval '7 days'
                WHERE booking_id = $1
            `, [linked.booking_id]);
            assert.equal((await review(linked.booking_id)).status, 409);
            const completion = await complete(linked.booking_id);
            assert.equal(completion.status, 200);
            assert.deepEqual(await completion.json(), { booking_id: linked.booking_id, status: 'Completed' });
            assert.equal((await complete(linked.booking_id)).status, 200);

            const inMyBookings = (await list(token)).find((entry) => entry.booking_id === linked.booking_id);
            assert.equal(inMyBookings.can_review, true);
            assert.equal(inMyBookings.review, null);
            const anotherCustomer = await review(linked.booking_id, { customerId: customer.customerId }, otherToken);
            const missingBooking = await review(2_147_483_647);
            assert.equal(anotherCustomer.status, 404);
            assert.equal(missingBooking.status, 404);
            assert.deepEqual(await anotherCustomer.json(), await missingBooking.json());
            assert.equal((await review(linked.booking_id, { rating: 6 })).status, 400);
            assert.equal((await review(linked.booking_id, { rating: 2.5 })).status, 400);
            assert.equal((await review(linked.booking_id, { comment: 'a'.repeat(1001) })).status, 400);

            const submissions = await Promise.all([
                review(linked.booking_id, { comment: ' Great court. ' }),
                review(linked.booking_id, { comment: ' Great court. ' }),
            ]);
            assert.deepEqual(submissions.map((response) => response.status).sort(), [201, 409]);
            const storedReview = await submissions.find((response) => response.status === 201).json();
            assert.equal(storedReview.booking_id, linked.booking_id);
            assert.equal(storedReview.rating, 5);
            assert.equal(storedReview.comment, 'Great court.');
            const updated = (await list(token)).find((entry) => entry.booking_id === linked.booking_id);
            assert.equal(updated.can_review, false);
            assert.deepEqual(updated.review, storedReview);

            const { rows: [summary] } = await pool.query(`
                SELECT avg_rating, review_count FROM vw_court_ratings_summary WHERE court_id = $1
            `, [linked.court_id]);
            assert.deepEqual(summary, { avg_rating: '5.00', review_count: '1' });
        });

        await staffTest.test('cleanup removes eligible cancellations and preserves paid and linked records', async () => {
            const cleanup = (bookingId, sessionToken = deskToken) => fetch(
                baseUrl + '/api/staff/bookings/' + bookingId, {
                    method: 'DELETE',
                    headers: sessionToken ? { Authorization: 'Bearer ' + sessionToken } : {},
                },
            );
            const bookingAndPayment = async (bookingId) => {
                const { rows } = await pool.query(`
                    SELECT b.status, p.payment_id, p.payment_status, p.amount, p.payment_date, p.received_by_staff_id
                    FROM booking b LEFT JOIN payment p USING (booking_id) WHERE b.booking_id = $1
                `, [bookingId]);
                return rows;
            };

            assert.equal((await cleanup(winner.booking_id, null)).status, 401);
            assert.equal((await cleanup(winner.booking_id, token)).status, 403);
            assert.equal((await cleanup(winner.booking_id, coachToken)).status, 403);
            assert.equal((await cleanup('invalid')).status, 400);
            const active = await cleanup(replacement.booking_id);
            assert.equal(active.status, 409);
            assert.equal((await active.json()).code, 'booking_not_cancelled');
            assert.equal((await bookingAndPayment(replacement.booking_id))[0].status, 'Reserved');

            const [left, right] = await Promise.all([cleanup(winner.booking_id), cleanup(winner.booking_id)]);
            assert.deepEqual([left.status, right.status].sort(), [204, 404]);
            assert.deepEqual(await bookingAndPayment(winner.booking_id), []);
            const deletedPayment = await pool.query('SELECT 1 FROM payment WHERE payment_id = $1', [winner.payment.payment_id]);
            assert.equal(deletedPayment.rowCount, 0);
            const court2 = (await (await schedule(operatingDate)).json()).courts.find((court) => court.court_id === 2);
            assert.deepEqual(court2.bookings.map((entry) => entry.booking_id), [replacement.booking_id]);

            // Exercise a paid cancellation imported from outside the current customer cancellation flow.
            await pool.query("UPDATE booking SET status = 'Cancelled' WHERE booking_id = $1", [visit.booking_id]);
            const paidBefore = await bookingAndPayment(visit.booking_id);
            assert.equal(paidBefore[0].payment_status, 'Paid');
            const paid = await cleanup(visit.booking_id);
            assert.equal(paid.status, 409);
            assert.equal((await paid.json()).code, 'booking_has_paid_payment');
            assert.deepEqual(await bookingAndPayment(visit.booking_id), paidBefore);

            const legacyCancelled = async (startTime) => {
                const response = await postBooking({ courtId: 4, startTime, durationMinutes: 60 });
                assert.equal(response.status, 201);
                const created = await response.json();
                assert.equal((await cancel(created.booking_id)).status, 200);
                return created;
            };
            const linkedReview = await legacyCancelled('11:00');
            await pool.query('INSERT INTO review_rating (booking_id, rating) VALUES ($1, 5)', [linkedReview.booking_id]);
            const linkedBefore = await bookingAndPayment(linkedReview.booking_id);
            const blocked = await cleanup(linkedReview.booking_id);
            assert.equal(blocked.status, 409);
            assert.equal((await blocked.json()).code, 'booking_has_linked_records');
            assert.deepEqual(await bookingAndPayment(linkedReview.booking_id), linkedBefore);

            const withoutPayment = await legacyCancelled('12:00');
            await pool.query('DELETE FROM payment WHERE payment_id = $1', [withoutPayment.payment.payment_id]);
            assert.equal((await cleanup(withoutPayment.booking_id)).status, 204);
            assert.deepEqual(await bookingAndPayment(withoutPayment.booking_id), []);
        });
    });

    await t.test('court explorer filters by sport and returns verified ratings and equipment', async () => {
        await pool.query(`
            INSERT INTO facility_court (court_name, sport_type, hourly_rate)
            VALUES ('Unstocked Tennis Court', 'Tennis', 3500)
        `);

        const getCourts = (filter = '') => fetch(baseUrl + '/api/courts' + filter);
        const allResponse = await getCourts();
        assert.equal(allResponse.status, 200);
        const all = await allResponse.json();
        assert.equal(all.length, 8);
        assert.deepEqual([...new Set(all.map((court) => court.sport_type))], ['Padel', 'Futsal', 'Cricket', 'Tennis']);

        const padelResponse = await getCourts('?sport=pAdEl');
        assert.equal(padelResponse.status, 200);
        const padel = await padelResponse.json();
        assert.deepEqual(padel.map((court) => court.court_name), [
            'Padel Court 1', 'Padel Court 2', 'Padel Court 3', 'Padel Court 4',
        ]);
        assert.equal(padel[0].hourly_rate, '6000.00');
        assert.equal(padel[0].status, 'Active');
        assert.equal(padel[0].average_rating, 0);
        assert.equal(padel[0].review_count, 0);
        const racket = padel[0].equipment.find((item) => item.item_name === 'Padel Rackets');
        assert.equal(racket.is_included, true);
        assert.equal(racket.rental_rate, '0.00');
        assert.equal(racket.stock_qty, 4);
        assert.deepEqual(padel.slice(2).map((court) => [court.average_rating, court.review_count]), [[5, 1], [4, 1]]);

        const futsalResponse = await getCourts('?sport=Futsal');
        assert.equal(futsalResponse.status, 200);
        const futsal = await futsalResponse.json();
        assert.equal(futsal.length, 1);
        assert.equal(futsal[0].average_rating, 5);
        assert.equal(futsal[0].review_count, 1);
        assert.deepEqual(futsal[0].equipment.map(({ equipment_id, ...item }) => item), [{
            item_name: 'Futsal Bibs', is_included: false, rental_rate: '250.00', stock_qty: 12,
        }]);

        const cricket = all.find((court) => court.sport_type === 'Cricket');
        assert.equal(cricket.average_rating, 0);
        assert.equal(cricket.review_count, 0);
        assert.deepEqual(all.find((court) => court.court_name === 'Unstocked Tennis Court').equipment, []);
        assert.equal((await getCourts('?sport=Squash')).status, 400);
        assert.equal((await getCourts('?sport=Padel&sport=Tennis')).status, 400);
    });

    await t.test('coach selection respects overnight availability and cross-court conflicts', async () => {
        const getCoaches = (params = {}) => fetch(baseUrl + '/api/coaches?' + new URLSearchParams(params));
        const listCoaches = async (params) => {
            const response = await getCoaches(params);
            assert.equal(response.status, 200);
            return response.json();
        };
        const roster = await listCoaches();
        assert.deepEqual(roster.map((entry) => entry.full_name), ['Demo Coach One', 'Demo Coach Two', 'Test Coach']);
        for (const entry of roster) {
            assert.deepEqual(Object.keys(entry).sort(), ['coach_id', 'full_name']);
        }
        const [coach, otherCoach] = roster;
        const slot = { operatingDate, startTime: '02:30', durationMinutes: 60 };
        assert.equal((await getCoaches({ operatingDate })).status, 400);
        assert.equal((await getCoaches({ ...slot, durationMinutes: 30 })).status, 400);
        assert.equal((await getCoaches({ ...slot, startTime: '03:30' })).status, 400);
        assert.equal((await getCoaches({ ...slot, operatingDate: '2020-01-01' })).status, 400);
        assert.deepEqual(await listCoaches(slot), roster);

        const booked = await postBooking({ ...slot, courtId: 4, coachId: coach.coach_id });
        assert.equal(booked.status, 201);
        const assigned = await booked.json();
        const nextDate = new Date(Date.parse(operatingDate) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        assert.equal(Date.parse(assigned.starts_at), Date.parse(nextDate + 'T02:30:00+05:00'));
        assert.equal(assigned.staff_coach_id, coach.coach_id);
        assert.equal(booking.staff_coach_id, null);
        assert.deepEqual(await listCoaches(), roster);
        const available = await listCoaches({ ...slot, startTime: '02:00' });
        assert.equal(available.some((entry) => entry.coach_id === coach.coach_id), false);
        assert.equal(available.some((entry) => entry.coach_id === otherCoach.coach_id), true);
        assert.deepEqual(await listCoaches({ ...slot, startTime: '01:30' }), roster);

        const conflict = await postBooking({ ...slot, courtId: 5, coachId: coach.coach_id });
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).code, 'coach_conflict');
        assert.equal((await cancel(assigned.booking_id)).status, 200);
        assert.deepEqual(await listCoaches(slot), roster);
        assert.equal((await postBooking({ ...slot, courtId: 5, coachId: coach.coach_id })).status, 201);
    });

    await pool.query('UPDATE account_session SET expires_at = now() WHERE user_id = $1', [customer.customerId]);
    assert.equal((await postBooking()).status, 401);
    assert.equal((await cancel(booking.booking_id)).status, 401);
});
