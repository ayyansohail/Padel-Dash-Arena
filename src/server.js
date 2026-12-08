import pg from 'pg';
import { createApp } from './app.js';

const connectionString = process.env.DATABASE_URL;
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST || '0.0.0.0';

if (!connectionString) {
    throw new Error('Set DATABASE_URL to start the API.');
}

const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
pool.on('error', (error) => console.error('Idle PostgreSQL connection failed:', error));

try {
    await pool.query('SELECT 1');
} catch (error) {
    await pool.end();
    throw error;
}

const server = createApp({ pool }).listen(port, host, () => {
    console.log(`Padel Dash API listening on http://${host}:${server.address().port}`);
});