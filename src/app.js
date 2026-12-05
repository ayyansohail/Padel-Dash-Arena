import express from 'express';
import { createCustomerAuth } from './customer-auth.js';

const durations = [60, 90, 120];
const paymentMethods = ['Cash', 'Card', 'App Wallet'];

function isId(value) {
    return Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

function isOperatingDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
        return false;
    }
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const bookingErrors = {
    '22023': [400, 'invalid_booking'],
    P2001: [403, 'invalid_customer'],
    P2002: [422, 'coach_not_found'],
    P2003: [404, 'court_not_found'],
    P2004: [409, 'court_unavailable'],
};

export function createApp({ pool }) {
    const app = express();
    const { router, requireCustomer } = createCustomerAuth(pool);
    app.disable('x-powered-by');
    app.use(express.json({ limit: '16kb' }));
    app.use('/api/auth', router);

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

    app.post('/api/bookings', requireCustomer, async (req, res) => {
        const {
            courtId, operatingDate, startTime, durationMinutes, coachId = null, paymentMethod = 'Cash',
        } = req.body ?? {};
        if (!isId(courtId) || (coachId !== null && !isId(coachId)) || !isOperatingDate(operatingDate)
            || typeof startTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)
            || !durations.includes(durationMinutes) || !paymentMethods.includes(paymentMethod)) {
            return res.status(400).json({
                error: 'Provide a valid courtId, operatingDate, startTime, durationMinutes, coachId and paymentMethod.',
            });
        }

        const params = [res.locals.customerId, courtId, coachId, operatingDate, startTime, durationMinutes, paymentMethod];
        const sql = "CALL sp_create_booking_with_payment($1, $2, $3, $4, $5, $6, $7, 'Online', NULL)";
        // A deadlock rolls back the entire CALL. Retry once so the remaining booking can win.
        const { rows } = await pool.query(sql, params).catch((error) => {
            if (error.code === '40P01') {
                return pool.query(sql, params);
            }
            throw error;
        });
        res.status(201).json(rows[0].result);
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
