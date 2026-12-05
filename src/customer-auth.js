import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const passwordHashPattern = /^scrypt:v1:([a-f0-9]{32}):([a-f0-9]{128})$/;
const emailPattern = /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/u;
const invalidCredentials = { error: 'Invalid email or password.' };

function normalizedText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function validEmail(email) {
    return email.length <= 120 && emailPattern.test(email);
}

function passwordLength(value) {
    return typeof value === 'string' ? [...value].length : 0;
}

async function hashPassword(password) {
    const salt = randomBytes(16);
    const key = await deriveKey(password, salt, 64, scryptOptions);
    return `scrypt:v1:${salt.toString('hex')}:${key.toString('hex')}`;
}

async function passwordMatches(password, storedHash) {
    const match = passwordHashPattern.exec(storedHash ?? '');
    // Perform the same derivation even when the account has no usable hash.
    const salt = match ? Buffer.from(match[1], 'hex') : Buffer.alloc(16);
    const expected = match ? Buffer.from(match[2], 'hex') : Buffer.alloc(64);
    const key = await deriveKey(password, salt, expected.length, scryptOptions);
    return timingSafeEqual(key, expected) && match !== null;
}

function tokenHash(token) {
    return createHash('sha256').update(token).digest();
}

export function createCustomerAuth(pool) {
    const router = express.Router();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });

    router.post('/register', async (req, res) => {
        const fullName = normalizedText(req.body?.fullName);
        const email = normalizedText(req.body?.email).toLowerCase();
        const phone = normalizedText(req.body?.phone);
        const password = req.body?.password;
        const length = passwordLength(password);
        if (!fullName || fullName.length > 100 || /[\x00-\x1f\x7f]/u.test(fullName)
            || !validEmail(email) || !/^\+92\d{10}$/.test(phone) || length < 15 || length > 128) {
            return res.status(400).json({
                error: 'Provide a name, valid email, Pakistani phone number (+92 and 10 digits), and a 15–128 character password.',
            });
        }

        const passwordHash = await hashPassword(password);
        const { rows } = await pool.query(`
            INSERT INTO user_account (full_name, email, phone, password_hash, user_type)
            VALUES ($1, $2, $3, $4, 'Customer')
            ON CONFLICT DO NOTHING
            RETURNING user_id AS "customerId", full_name AS "fullName", email, phone
        `, [fullName, email, phone, passwordHash]);
        if (!rows[0]) {
            return res.status(409).json({ error: 'An account already uses that email or phone number.' });
        }
        res.status(201).json({ customer: rows[0] });
    });

    router.post('/login', async (req, res) => {
        const email = normalizedText(req.body?.email).toLowerCase();
        const password = req.body?.password;
        const length = passwordLength(password);
        if (!validEmail(email) || length === 0 || length > 128) {
            return res.status(401).json(invalidCredentials);
        }

        const { rows } = await pool.query(`
            SELECT user_id AS "customerId", full_name AS "fullName", email, phone, password_hash
            FROM user_account WHERE lower(email) = $1 AND user_type = 'Customer'
        `, [email]);
        const { password_hash: storedHash, ...customer } = rows[0] ?? {};
        if (!await passwordMatches(password, storedHash)) {
            return res.status(401).json(invalidCredentials);
        }

        const token = randomBytes(32).toString('base64url');
        const { rows: sessions } = await pool.query(`
            INSERT INTO customer_session (token_hash, customer_id) VALUES ($1, $2)
            RETURNING expires_at AS "expiresAt"
        `, [tokenHash(token), customer.customerId]);
        res.json({ token, expiresAt: sessions[0].expiresAt, customer });
    });

    async function requireCustomer(req, res, next) {
        res.set('Cache-Control', 'no-store');
        const authorization = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get('Authorization') ?? '');
        if (authorization) {
            const { rows } = await pool.query(`
                SELECT s.customer_id
                FROM customer_session s
                JOIN user_account u ON u.user_id = s.customer_id
                WHERE s.token_hash = $1 AND s.expires_at > now() AND u.user_type = 'Customer'
            `, [tokenHash(authorization[1])]);
            if (rows[0]) {
                res.locals.customerId = rows[0].customer_id;
                return next();
            }
        }

        res.set('WWW-Authenticate', 'Bearer');
        res.status(401).json({ error: 'Sign in to continue.' });
    }

    return { router, requireCustomer };
}
