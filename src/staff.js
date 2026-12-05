import express from 'express';
import { createBooking, durations, isId, isOperatingDate, isStartTime } from './booking.js';

export function createStaffRouter({ pool, requireCashStaff }) {
    const router = express.Router();
    router.use(requireCashStaff);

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
