import { readFileSync } from 'node:fs';
import pg from 'pg';
import { hashPassword, invalidAccountDetails, validateAccountDetails } from '../src/auth.js';

const [fullName, email, phone, role] = process.argv.slice(2);
if (!['Admin', 'FrontDesk', 'Coach'].includes(role) || !process.env.DATABASE_URL || process.stdin.isTTY) {
    throw new Error('Set DATABASE_URL and pipe a password on stdin to staff:create -- "<name>" <email> <phone> <Admin|FrontDesk|Coach>.');
}

const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
const account = validateAccountDetails({ fullName, email, phone, password });
if (!account) {
    throw new Error(invalidAccountDetails);
}
const passwordHash = await hashPassword(account.password);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
try {
    await client.connect();
    const { rows } = await client.query(`
        INSERT INTO user_account (full_name, email, phone, password_hash, user_type, staff_role)
        VALUES ($1, $2, $3, $4, 'Staff', $5)
        ON CONFLICT DO NOTHING
        RETURNING user_id
    `, [account.fullName, account.email, account.phone, passwordHash, role]);
    if (!rows[0]) {
        throw new Error('An account already uses that email or phone number.');
    }
    console.log(`Created ${role} staff account ${rows[0].user_id}.`);
} finally {
    await client.end();
}
