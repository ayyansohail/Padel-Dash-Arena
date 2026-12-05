import express from 'express';
import { createBooking, durations, isId, isOperatingDate, isStartTime } from './booking.js';

export function createStaffRouter({ pool, requireCashStaff }) {
    const router = express.Router();
    router.use(requireCashStaff);

    router.get('/schedule', async (req, res) => {
        const { operatingDate } = req.query;
        if (!isOperatingDate(operatingDate)) {
            return res.status(400).json({ error: 'A valid operatingDate (YYYY-MM-DD) is required.' });
        }

        const { rows: [schedule] } = await pool.query(`
            WITH day AS (
                SELECT arena_hours($1::date) AS hours
            ), booked_courts AS (
                SELECT b.court_id, jsonb_agg(jsonb_build_object(
                    'booking_id', b.booking_id,
                    'starts_at', b.starts_at,
                    'ends_at', b.ends_at,
                    'status', b.status,
                    'booking_source', b.booking_source,
                    'customer_name', COALESCE(u.full_name, b.walk_in_name),
                    'payment', CASE WHEN p.payment_id IS NOT NULL THEN jsonb_build_object(
                        'payment_id', p.payment_id,
                        'payment_method', p.payment_method,
                        'payment_status', p.payment_status
                    ) END
                ) ORDER BY b.starts_at, b.booking_id) AS bookings
                FROM day
                JOIN booking b ON tstzrange(b.starts_at, b.ends_at, '[)') && day.hours
                LEFT JOIN payment p USING (booking_id)
                LEFT JOIN user_account u ON u.user_id = b.customer_id
                GROUP BY b.court_id
            )
            SELECT lower(day.hours) AS opens_at, upper(day.hours) AS closes_at,
                   (
                       SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'court_id', c.court_id, 'court_name', c.court_name,
                           'sport_type', c.sport_type, 'status', c.status,
                           'bookings', COALESCE(bc.bookings, '[]'::jsonb)
                       ) ORDER BY c.court_id), '[]'::jsonb)
                       FROM facility_court c LEFT JOIN booked_courts bc USING (court_id)
                   ) AS courts
            FROM day
        `, [operatingDate]);
        res.json({ operating_date: operatingDate, ...schedule });
    });

    router.patch('/courts/:courtId/status', async (req, res) => {
        const courtId = Number(req.params.courtId);
        if (!/^\d+$/.test(req.params.courtId) || !isId(courtId)) {
            return res.status(400).json({ error: 'A valid court ID is required.' });
        }

        const { status } = req.body ?? {};
        if (status !== 'Active' && status !== 'Maintenance') {
            return res.status(400).json({ error: 'Status must be Active or Maintenance.' });
        }

        const { rows: [court] } = await pool.query(`
            UPDATE facility_court SET status = $2 WHERE court_id = $1
            RETURNING court_id, court_name, sport_type, status
        `, [courtId, status]);

        if (!court) {
            return res.status(404).json({ error: 'Court not found.' });
        }
        res.json(court);
    });

    router.post('/bookings/walk-in', async (req, res) => {
        const {
            courtId, durationMinutes, customerId = null, coachId = null,
            operatingDate = null, startTime = null, guestName = null, guestPhone = null,
        } = req.body ?? {};
        const hasSchedule = operatingDate !== null || startTime !== null;
        if (!isId(courtId) || !durations.includes(durationMinutes) || (coachId !== null && !isId(coachId))
            || (hasSchedule && (!isOperatingDate(operatingDate) || !isStartTime(startTime)))) {
            return res.status(400).json({ error: 'Provide a valid court, duration, and optional coach and schedule.' });
        }

        const name = typeof guestName === 'string' ? guestName.trim() : null;
        const phone = typeof guestPhone === 'string' ? guestPhone.trim() : null;
        const validGuest = name && name.length <= 100 && !/[\x00-\x1f\x7f]/u.test(name)
            && (guestPhone === null || /^\+92\d{10}$/.test(phone ?? ''));
        if (customerId === null ? !validGuest : !isId(customerId) || guestName !== null || guestPhone !== null) {
            return res.status(400).json({ error: 'Provide an existing customer ID or a guest name and optional Pakistani phone number.' });
        }

        const sql = `
            CALL sp_create_reservation($1, $2, $3, $4, $5, $6, 'Cash', 'WhatsApp/Walk-in', $7, $8, $9, NULL)
        `;
        const params = [
            customerId, courtId, coachId, operatingDate, startTime, durationMinutes,
            res.locals.staffId, name, phone,
        ];
        res.status(201).json(await createBooking(pool, sql, params));
    });

    router.post('/bookings/:bookingId/complete', async (req, res) => {
        const bookingId = Number(req.params.bookingId);
        if (!/^\d+$/.test(req.params.bookingId) || !isId(bookingId)) {
            return res.status(400).json({ error: 'A valid booking ID is required.' });
        }
        const { rows: [completion] } = await pool.query(
            'SELECT fn_complete_booking($1, $2) AS result', [res.locals.staffId, bookingId],
        );
        res.json(completion.result);
    });

    router.delete('/bookings/:bookingId', async (req, res) => {
        const bookingId = Number(req.params.bookingId);
        if (!/^\d+$/.test(req.params.bookingId) || !isId(bookingId)) {
            return res.status(400).json({ error: 'A valid booking ID is required.' });
        }

        await pool.query('SELECT fn_delete_cancelled_booking($1, $2)', [res.locals.staffId, bookingId]);
        res.status(204).end();
    });

    router.get('/payments/cash/pending', async (_req, res) => {
        const { rows } = await pool.query(`
            SELECT cash.*, c.court_name, b.booking_source, b.ends_at,
                   COALESCE(u.full_name, b.walk_in_name) AS customer_name,
                   COALESCE(u.phone, b.walk_in_phone) AS customer_phone
            FROM vw_pending_cash_payments cash
            JOIN booking b USING (booking_id)
            JOIN facility_court c ON c.court_id = cash.court_id
            LEFT JOIN user_account u ON u.user_id = cash.customer_id
            ORDER BY cash.starts_at, cash.payment_id
        `);
        res.json(rows);
    });

    router.post('/payments/:paymentId/mark-cash-paid', async (req, res) => {
        const paymentId = Number(req.params.paymentId);
        if (!/^\d+$/.test(req.params.paymentId) || !isId(paymentId)) {
            return res.status(400).json({ error: 'A valid payment ID is required.' });
        }

        const { rows: [settlement] } = await pool.query(
            'SELECT fn_settle_cash_payment($1, $2) AS result', [res.locals.staffId, paymentId],
        );
        res.json(settlement.result);
    });

    return router;
}
