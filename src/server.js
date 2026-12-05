import pg from 'pg';
import { createApp, isId } from './app.js';

const connectionString = process.env.DATABASE_URL;
const demoCustomerId = Number(process.env.DEMO_CUSTOMER_ID);
const port = Number(process.env.PORT ?? 3001);

if (!connectionString || !isId(demoCustomerId)) {
    throw new Error('Set DATABASE_URL and DEMO_CUSTOMER_ID to start the local demo API.');
}
if (process.env.NODE_ENV === 'production') {
    throw new Error('The local demo requires real authentication before production use.');
}

const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
pool.on('error', (error) => console.error('Idle PostgreSQL connection failed:', error));

try {
    await pool.query('SELECT 1');
} catch (error) {
    await pool.end();
    throw error;
}

const server = createApp({ pool, demoCustomerId }).listen(port, '127.0.0.1', () => {
    console.log(`Padel Dash API listening on http://127.0.0.1:${server.address().port}`);
});
