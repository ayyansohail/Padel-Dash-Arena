BEGIN;

CREATE UNIQUE INDEX user_account_email_lower_unique ON user_account (lower(email));

CREATE TABLE customer_session (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    customer_id integer NOT NULL REFERENCES user_account(user_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);

COMMIT;
