import express from 'express';
import { createAuth } from './auth.js';
import { createBooking, durations, isId, isOperatingDate, isStartTime } from './booking.js';
import { createStaffRouter } from './staff.js';

const paymentMethods = ['Cash', 'Card', 'App Wallet'];

const bookingErrors = {
    '22023': [400, 'invalid_booking'],
    P2001: [403, 'invalid_customer'],
    P2002: [422, 'coach_not_found'],
    P2003: [404, 'court_not_found'],
    P2004: [409, 'court_unavailable'],
    P2005: [409, 'booking_cancelled'],
    P2010: [403, 'cash_staff_required'],
    P2011: [404, 'payment_not_found'],
    P2012: [409, 'payment_not_cash'],
    P2013: [409, 'booking_not_reserved'],
};

export function createApp({ pool }) {
    const app = express();
    const { router, requireCustomer, requireCashStaff } = createAuth(pool);
    app.disable('x-powered-by');
    app.use(express.json({ limit: '16kb' }));
    app.use('/api/auth', router);
    app.use('/api/staff', createStaffRouter({ pool, requireCashStaff }));

    app.get('/api/courts', async (_req, res) => {
        const { rows } = await pool.query(`
            SELECT court_id, court_name, sport_type, hourly_rate, status
            FROM facility_court ORDER BY court_id
        `);
        res.json(rows);
    });

    app.get('/api/courts/:courtId/availability', async (req, res) => {
        const courtId = Number(req.params.courtId);
        const { operatingDate } = req.query;
        if (!isId(courtId) || !isOperatingDate(operatingDate)) {
            return res.status(400).json({ error: 'A valid court ID and operatingDate are required.' });
        }

        const { rows } = await pool.query(`
            SELECT c.court_id, c.status, lower(day.hours) AS opens_at, upper(day.hours) AS closes_at,
                   COALESCE((
                       SELECT jsonb_agg(jsonb_build_object(
                           'starts_at', b.starts_at, 'ends_at', b.ends_at
                       ) ORDER BY b.starts_at)
                       FROM booking b
                       WHERE b.court_id = c.court_id AND b.status <> 'Cancelled'
                         AND tstzrange(b.starts_at, b.ends_at, '[)') && day.hours
                   ), '[]'::jsonb) AS occupied
            FROM facility_court c
            CROSS JOIN (SELECT arena_hours($2::date) AS hours) day
            WHERE c.court_id = $1
        `, [courtId, operatingDate]);
        if (!rows[0]) {
            return res.status(404).json({ error: 'Court not found.' });
        }
        res.json({ ...rows[0], operating_date: operatingDate });
    });

    app.get('/api/bookings', requireCustomer, async (_req, res) => {
        const { rows } = await pool.query(`
            SELECT b.booking_id, b.court_id, c.court_name, c.sport_type,
                   b.staff_coach_id, coach.full_name AS coach_name,
                   arena_operating_date(b.starts_at)::text AS operating_date,
                   b.starts_at, b.ends_at, b.status, b.booking_source, b.total_amount,
                   CASE WHEN p.payment_id IS NOT NULL THEN jsonb_build_object(
                       'payment_id', p.payment_id, 'amount', p.amount::text,
                       'payment_method', p.payment_method, 'payment_status', p.payment_status,
                       'payment_date', p.payment_date
                   ) END AS payment,
                   COALESCE(b.status = 'Reserved' AND b.starts_at > statement_timestamp()
                       AND p.payment_status = 'Pending', false) AS can_cancel
            FROM booking b
            JOIN facility_court c USING (court_id)
            LEFT JOIN user_account coach ON coach.user_id = b.staff_coach_id
            LEFT JOIN payment p USING (booking_id)
            WHERE b.customer_id = $1
            ORDER BY b.starts_at DESC, b.booking_id DESC
        `, [res.locals.customerId]);
        res.json(rows);
    });

    app.post('/api/bookings', requireCustomer, async (req, res) => {
        const {
            courtId, operatingDate, startTime, durationMinutes, coachId = null, paymentMethod = 'Cash',
        } = req.body ?? {};
        if (!isId(courtId) || (coachId !== null && !isId(coachId)) || !isOperatingDate(operatingDate)
            || !isStartTime(startTime)
            || !durations.includes(durationMinutes) || !paymentMethods.includes(paymentMethod)) {
            return res.status(400).json({
                error: 'Provide a valid courtId, operatingDate, startTime, durationMinutes, coachId and paymentMethod.',
            });
        }

        const params = [res.locals.customerId, courtId, coachId, operatingDate, startTime, durationMinutes, paymentMethod];
        const sql = "CALL sp_create_booking_with_payment($1, $2, $3, $4, $5, $6, $7, 'Online', NULL)";
        res.status(201).json(await createBooking(pool, sql, params));
    });

    app.post('/api/bookings/:bookingId/cancel', requireCustomer, async (req, res) => {
        const bookingId = Number(req.params.bookingId);
        if (!/^\d+$/.test(req.params.bookingId) || !isId(bookingId)) {
            return res.status(400).json({ error: 'A valid booking ID is required.' });
        }

        // Take the payment lock before updating the booking, in the same order as payment settlement.
        const { rows: [outcome] } = await pool.query(`
            WITH owned AS (
                SELECT booking_id FROM booking WHERE booking_id = $1 AND customer_id = $2
            ), pending_payment AS (
                SELECT p.booking_id
                FROM payment p JOIN owned USING (booking_id)
                WHERE p.payment_status = 'Pending'
                FOR UPDATE OF p
            ), cancelled AS (
                UPDATE booking b SET status = 'Cancelled'
                FROM pending_payment p
                WHERE b.booking_id = p.booking_id AND b.customer_id = $2
                  AND b.status = 'Reserved' AND b.starts_at > statement_timestamp()
                RETURNING b.status
            )
            SELECT EXISTS (SELECT 1 FROM owned) AS owned, (SELECT status FROM cancelled) AS status
        `, [bookingId, res.locals.customerId]);

        if (!outcome.owned) {
            return res.status(404).json({ error: 'Booking not found.' });
        }
        if (!outcome.status) {
            return res.status(409).json({
                code: 'booking_not_cancellable',
                error: 'Only future reservations with a pending payment can be cancelled.',
            });
        }
        res.json({ booking_id: bookingId, status: outcome.status, can_cancel: false });
    });

    app.use((error, _req, res, _next) => {
        if (error.type === 'entity.parse.failed') {
            return res.status(400).json({ error: 'Malformed JSON.' });
        }
        if (error.type === 'entity.too.large') {
            return res.status(413).json({ error: 'Request body too large.' });
        }
        if (error.code === '23P01') {
            const isCoachConflict = error.constraint === 'booking_coach_no_overlap';
            return res.status(409).json({
                code: isCoachConflict ? 'coach_conflict' : 'slot_conflict',
                error: isCoachConflict ? 'The coach is already booked.' : 'The court is already booked.',
            });
        }
        const bookingError = bookingErrors[error.code];
        if (bookingError) {
            const [status, code] = bookingError;
            return res.status(status).json({ code, error: error.message });
        }
        if (error.code === '40P01') {
            return res.status(503).json({ error: 'Booking temporarily unavailable. Please retry.' });
        }
        console.error('Unexpected API error:', error.code ?? error.name);
        res.status(500).json({ error: 'Internal server error.' });
    });

    return app;
}
