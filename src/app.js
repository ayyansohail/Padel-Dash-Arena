import express from 'express';
import { createAuth } from './auth.js';
import { createBooking, durations, isId, isOperatingDate, isStartTime } from './booking.js';
import { createStaffRouter } from './staff.js';

const sportTypes = ['Padel', 'Futsal', 'Cricket', 'Tennis'];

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
    P2020: [404, 'booking_not_found'],
    P2021: [409, 'booking_not_completed'],
    P2022: [409, 'review_already_submitted'],
    P2023: [409, 'booking_not_completable'],
    P2024: [400, 'invalid_review'],
    P2030: [409, 'booking_not_cancelled'],
    P2031: [409, 'booking_has_paid_payment'],
    P2032: [409, 'booking_has_linked_records'],
};

export function createApp({ pool }) {
    const app = express();
    const { router, requireCustomer, requireCashStaff } = createAuth(pool);
    app.disable('x-powered-by');
    app.use(express.json({ limit: '16kb' }));
    app.use('/api/auth', router);
    app.use('/api/staff', createStaffRouter({ pool, requireCashStaff }));

    app.get('/api/courts', async (req, res) => {
        const { sport } = req.query;
        const requestedSport = typeof sport === 'string' ? sport.trim().toLowerCase() : null;
        const sportType = sportTypes.find((type) => type.toLowerCase() === requestedSport);
        if (sport !== undefined && !sportType) {
            return res.status(400).json({ error: 'Sport must be Padel, Futsal, Cricket, or Tennis.' });
        }

        const { rows } = await pool.query(`
            SELECT c.court_id, c.court_name, c.sport_type, c.hourly_rate, c.status,
                   COALESCE(v.avg_rating, 0)::double precision AS average_rating,
                   COALESCE(v.review_count, 0)::integer AS review_count,
                   COALESCE((
                       SELECT jsonb_agg(jsonb_build_object(
                           'equipment_id', e.equipment_id, 'item_name', e.item_name,
                           'stock_qty', e.stock_qty, 'is_included', e.is_included,
                           'rental_rate', e.rental_rate::text
                       ) ORDER BY e.item_name)
                       FROM equipment e WHERE e.court_id = c.court_id
                   ), '[]'::jsonb) AS equipment
            FROM facility_court c
            LEFT JOIN vw_court_ratings_summary v USING (court_id)
            WHERE ($1::varchar IS NULL OR c.sport_type = $1)
            ORDER BY c.court_id
        `, [sportType ?? null]);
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

    app.get('/api/coaches', async (req, res) => {
        const { operatingDate, startTime, durationMinutes } = req.query;
        const hasSlot = operatingDate !== undefined || startTime !== undefined || durationMinutes !== undefined;
        const duration = typeof durationMinutes === 'string' ? Number(durationMinutes) : null;
        if (hasSlot && (!isOperatingDate(operatingDate) || !isStartTime(startTime)
            || durationMinutes !== String(duration) || !durations.includes(duration))) {
            return res.status(400).json({
                error: 'Provide operatingDate, startTime, and a durationMinutes value of 60, 90, or 120 together.',
            });
        }

        const { rows: [{ valid, coaches }] } = await pool.query(`
            WITH requested_start AS (
                SELECT ($1::date + $2::time + CASE WHEN $2::time < time '04:00'
                    THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE 'Asia/Karachi' AS starts_at
            ), slot AS (
                SELECT CASE WHEN starts_at IS NOT NULL THEN tstzrange(
                    starts_at, starts_at + make_interval(mins => $3::integer), '[)'
                ) END AS span
                FROM requested_start
            )
            SELECT (slot.span IS NULL OR (lower(slot.span) > statement_timestamp()
                       AND slot.span <@ arena_hours($1::date))) AS valid,
                   (
                       SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'coach_id', u.user_id, 'full_name', u.full_name
                       ) ORDER BY u.full_name, u.user_id), '[]'::jsonb)
                       FROM user_account u
                       WHERE u.user_type = 'Staff' AND u.staff_role = 'Coach'
                         AND NOT EXISTS (
                             SELECT 1 FROM booking b
                             WHERE b.staff_coach_id = u.user_id AND b.status <> 'Cancelled'
                               AND tstzrange(b.starts_at, b.ends_at, '[)') && slot.span
                         )
                   ) AS coaches
            FROM slot
        `, [operatingDate ?? null, startTime ?? null, duration]);
        if (!valid) {
            return res.status(400).json({ error: 'The requested slot must be in the future and fit within arena hours.' });
        }
        res.json(coaches);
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
                       AND p.payment_status = 'Pending', false) AS can_cancel,
                   CASE WHEN r.review_id IS NOT NULL THEN jsonb_build_object(
                       'review_id', r.review_id, 'booking_id', r.booking_id,
                       'rating', r.rating, 'comment', r.comment
                   ) END AS review,
                   (b.status = 'Completed' AND r.review_id IS NULL) AS can_review
            FROM booking b
            JOIN facility_court c USING (court_id)
            LEFT JOIN user_account coach ON coach.user_id = b.staff_coach_id
            LEFT JOIN payment p USING (booking_id)
            LEFT JOIN review_rating r ON r.booking_id = b.booking_id AND b.status = 'Completed'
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
            || !durations.includes(durationMinutes)) {
            return res.status(400).json({
                error: 'Provide a valid courtId, operatingDate, startTime, durationMinutes, and optional coachId.',
            });
        }
        if (paymentMethod !== 'Cash') {
            return res.status(400).json({
                code: 'payment_method_not_supported',
                error: 'MVP checkout accepts cash only.',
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

    app.post('/api/bookings/:bookingId/review', requireCustomer, async (req, res) => {
        const bookingId = Number(req.params.bookingId);
        if (!/^\d+$/.test(req.params.bookingId) || !isId(bookingId)) {
            return res.status(400).json({ error: 'A valid booking ID is required.' });
        }

        const { rating, comment = null } = req.body ?? {};
        if (!Number.isInteger(rating) || rating < 1 || rating > 5
            || (comment !== null && (typeof comment !== 'string' || comment.includes('\0') || [...comment].length > 1000))) {
            return res.status(400).json({
                code: 'invalid_review',
                error: 'Provide an integer rating from 1 to 5 and an optional comment of up to 1,000 characters.',
            });
        }
        const { rows: [review] } = await pool.query(
            'SELECT * FROM fn_submit_verified_review($1, $2, $3, $4)',
            [res.locals.customerId, bookingId, rating, comment?.trim() || null],
        );
        res.status(201).json(review);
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
