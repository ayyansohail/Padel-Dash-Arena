import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import express from 'express';

const deriveKey = promisify(scrypt);
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const passwordHashPattern = /^scrypt:v1:([a-f0-9]{32}):([a-f0-9]{128})$/;
const emailPattern = /^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/u;
const invalidCredentials = { error: 'Invalid email or password.' };
export const invalidAccountDetails = 'Provide a name, valid email, Pakistani phone number (+92 and 10 digits), and a 15–128 character password.';

function normalizedText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function validEmail(email) {
    return email.length <= 120 && emailPattern.test(email);
}

function passwordLength(value) {
    return typeof value === 'string' ? [...value].length : 0;
}

export function validateAccountDetails(input) {
    const fullName = normalizedText(input?.fullName);
    const email = normalizedText(input?.email).toLowerCase();
    const phone = normalizedText(input?.phone);
    const password = input?.password;
    const length = passwordLength(password);
    if (!fullName || fullName.length > 100 || /[\x00-\x1f\x7f]/u.test(fullName)
        || !validEmail(email) || !/^\+92\d{10}$/.test(phone) || length < 15 || length > 128) {
        return null;
    }
    return { fullName, email, phone, password };
}

export async function hashPassword(password) {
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

export function createAuth(pool) {
    const router = express.Router();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });

    router.post('/register', async (req, res) => {
        const account = validateAccountDetails(req.body);
        if (!account) {
            return res.status(400).json({ error: invalidAccountDetails });
        }

        const { fullName, email, phone, password } = account;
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

    const login = (userType) => async (req, res) => {
        const email = normalizedText(req.body?.email).toLowerCase();
        const password = req.body?.password;
        const length = passwordLength(password);
        if (!validEmail(email) || length === 0 || length > 128) {
            return res.status(401).json(invalidCredentials);
        }

        const { rows } = await pool.query(`
            SELECT user_id, full_name AS "fullName", email, phone, password_hash, staff_role AS "staffRole"
            FROM user_account WHERE lower(email) = $1 AND user_type = $2
        `, [email, userType]);
        const { password_hash: storedHash, user_id: userId, staffRole, ...profile } = rows[0] ?? {};
        if (!await passwordMatches(password, storedHash)) {
            return res.status(401).json(invalidCredentials);
        }

        const token = randomBytes(32).toString('base64url');
        const { rows: sessions } = await pool.query(`
            INSERT INTO account_session (token_hash, user_id) VALUES ($1, $2)
            RETURNING expires_at AS "expiresAt"
        `, [tokenHash(token), userId]);
        const identity = userType === 'Customer'
            ? { customer: { customerId: userId, ...profile } }
            : { staff: { staffId: userId, ...profile, staffRole } };
        res.json({ token, expiresAt: sessions[0].expiresAt, ...identity });
    };

    router.post('/login', login('Customer'));
    router.post('/staff/login', login('Staff'));

    function requireAccount(userType, staffRoles = []) {
        return async (req, res, next) => {
            res.set('Cache-Control', 'no-store');
            const authorization = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get('Authorization') ?? '');
            if (authorization) {
                const { rows: [account] } = await pool.query(`
                    SELECT u.user_id, u.user_type, u.staff_role
                    FROM account_session s JOIN user_account u USING (user_id)
                    WHERE s.token_hash = $1 AND s.expires_at > now()
                `, [tokenHash(authorization[1])]);
                if (account) {
                    if (account.user_type !== userType
                        || (staffRoles.length > 0 && !staffRoles.includes(account.staff_role))) {
                        return res.status(403).json({ error: 'This account cannot access this endpoint.' });
                    }
                    const idField = userType === 'Customer' ? 'customerId' : 'staffId';
                    res.locals[idField] = account.user_id;
                    return next();
                }
            }

            res.set('WWW-Authenticate', 'Bearer');
            res.status(401).json({ error: 'Sign in to continue.' });
        };
    }

    return {
        router,
        requireCustomer: requireAccount('Customer'),
        requireCashStaff: requireAccount('Staff', ['Admin', 'FrontDesk']),
    };
}
