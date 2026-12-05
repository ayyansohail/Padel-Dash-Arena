export const durations = [60, 90, 120];

export function isId(value) {
    return Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

export function isOperatingDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
        return false;
    }
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isStartTime(value) {
    return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export async function createBooking(pool, sql, params) {
    // A deadlock rolls back the entire CALL. Retry once so the remaining booking can win.
    const { rows } = await pool.query(sql, params).catch((error) => {
        if (error.code === '40P01') {
            return pool.query(sql, params);
        }
        throw error;
    });
    return rows[0].result;
}
