-- Padel Dash & Arena submission schema for a fresh PostgreSQL 16 database.
-- Includes schema.sql and migrations 001 through 005 in order.
-- Apply seed.sql after this file to load the MVP demo data.

BEGIN;

-- schema.sql

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE user_account (
    user_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    full_name varchar(100) NOT NULL,
    email varchar(120) NOT NULL UNIQUE,
    phone varchar(20) NOT NULL UNIQUE,
    password_hash text NOT NULL,
    user_type varchar(15) NOT NULL CHECK (user_type IN ('Customer', 'Staff')),
    staff_role varchar(30),
    CHECK (
        (user_type = 'Customer' AND staff_role IS NULL)
        OR (user_type = 'Staff' AND staff_role IS NOT NULL
            AND staff_role IN ('Admin', 'Coach', 'FrontDesk'))
    )
);

CREATE TABLE facility_court (
    court_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    court_name varchar(60) NOT NULL UNIQUE,
    sport_type varchar(20) NOT NULL CHECK (sport_type IN ('Padel', 'Futsal', 'Cricket', 'Tennis')),
    hourly_rate numeric(10,2) NOT NULL CHECK (hourly_rate > 0),
    status varchar(20) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Maintenance'))
);

CREATE FUNCTION arena_operating_date(p_time timestamptz)
RETURNS date
LANGUAGE sql IMMUTABLE STRICT
AS $$
    SELECT ((p_time AT TIME ZONE 'Asia/Karachi') - interval '4 hours')::date
$$;

CREATE FUNCTION arena_hours(p_date date)
RETURNS tstzrange
LANGUAGE sql IMMUTABLE STRICT
AS $$
    SELECT tstzrange(
        (p_date + time '07:00') AT TIME ZONE 'Asia/Karachi',
        ((p_date + 1) + time '04:00') AT TIME ZONE 'Asia/Karachi',
        '[)'
    )
$$;

CREATE TABLE booking (
    booking_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES user_account(user_id) ON DELETE RESTRICT,
    court_id integer NOT NULL REFERENCES facility_court(court_id) ON DELETE RESTRICT,
    staff_coach_id integer REFERENCES user_account(user_id) ON DELETE SET NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    total_amount numeric(10,2) NOT NULL CHECK (total_amount >= 0),
    booking_source varchar(20) NOT NULL DEFAULT 'Online'
        CHECK (booking_source IN ('Online', 'WhatsApp/Walk-in')),
    status varchar(20) NOT NULL DEFAULT 'Reserved'
        CHECK (status IN ('Reserved', 'Confirmed', 'Completed', 'Cancelled')),
    CONSTRAINT booking_duration CHECK (
        ends_at - starts_at IN (interval '60 minutes', interval '90 minutes', interval '120 minutes')
    ),
    CONSTRAINT booking_operating_hours CHECK (
        tstzrange(starts_at, ends_at, '[)') <@ arena_hours(arena_operating_date(starts_at))
    ),
    CONSTRAINT booking_court_no_overlap EXCLUDE USING gist (
        court_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
    ) WHERE (status <> 'Cancelled'),
    CONSTRAINT booking_coach_no_overlap EXCLUDE USING gist (
        staff_coach_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
    ) WHERE (staff_coach_id IS NOT NULL AND status <> 'Cancelled')
);

CREATE TABLE payment (
    payment_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_id integer NOT NULL UNIQUE REFERENCES booking(booking_id) ON DELETE RESTRICT,
    amount numeric(10,2) NOT NULL CHECK (amount >= 0),
    payment_method varchar(20) NOT NULL CHECK (payment_method IN ('Cash', 'Card', 'App Wallet')),
    payment_status varchar(20) NOT NULL DEFAULT 'Pending' CHECK (payment_status IN ('Paid', 'Pending')),
    payment_date date,
    CHECK ((payment_status = 'Paid') = (payment_date IS NOT NULL))
);

CREATE TABLE equipment (
    equipment_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    court_id integer NOT NULL REFERENCES facility_court(court_id) ON DELETE RESTRICT,
    item_name varchar(100) NOT NULL,
    stock_qty integer NOT NULL CHECK (stock_qty >= 0),
    rental_rate numeric(10,2) NOT NULL DEFAULT 0 CHECK (rental_rate >= 0),
    is_included boolean NOT NULL DEFAULT true,
    UNIQUE (court_id, item_name),
    CHECK (NOT is_included OR rental_rate = 0)
);

CREATE TABLE review_rating (
    review_id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_id integer NOT NULL UNIQUE REFERENCES booking(booking_id) ON DELETE RESTRICT,
    rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment text
);

CREATE FUNCTION fn_sync_booking_on_payment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.payment_status = 'Paid' AND OLD.payment_status = 'Pending' THEN
        UPDATE booking SET status = 'Confirmed'
        WHERE booking_id = NEW.booking_id AND status = 'Reserved';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sync_booking_on_payment
AFTER UPDATE OF payment_status ON payment
FOR EACH ROW EXECUTE FUNCTION fn_sync_booking_on_payment();

CREATE PROCEDURE sp_create_booking_with_payment(
    IN p_customer_id integer,
    IN p_court_id integer,
    IN p_coach_id integer,
    IN p_operating_date date,
    IN p_start_time time,
    IN p_duration_minutes integer,
    IN p_payment_method varchar,
    IN p_source varchar,
    OUT result jsonb
)
LANGUAGE plpgsql
SET timezone TO 'UTC'
AS $$
DECLARE
    v_court facility_court%ROWTYPE;
    v_booking booking%ROWTYPE;
    v_payment payment%ROWTYPE;
    v_starts_at timestamptz;
    v_ends_at timestamptz;
BEGIN
    IF p_operating_date IS NULL OR p_start_time IS NULL OR p_start_time >= time '24:00'
        OR p_duration_minutes IS NULL OR p_duration_minutes NOT IN (60, 90, 120) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid booking date, time, or duration.';
    END IF;

    v_starts_at := (p_operating_date + p_start_time
        + CASE WHEN p_start_time < time '04:00' THEN interval '1 day' ELSE interval '0' END)
        AT TIME ZONE 'Asia/Karachi';
    v_ends_at := v_starts_at + make_interval(mins => p_duration_minutes);

    IF NOT (tstzrange(v_starts_at, v_ends_at, '[)') <@ arena_hours(p_operating_date)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The booking must fit within arena hours.';
    END IF;
    IF v_starts_at <= statement_timestamp() THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The booking must start in the future.';
    END IF;

    PERFORM 1 FROM user_account WHERE user_id = p_customer_id AND user_type = 'Customer' FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2001', MESSAGE = 'Customer not found.';
    END IF;
    IF p_coach_id IS NOT NULL THEN
        PERFORM 1 FROM user_account
        WHERE user_id = p_coach_id AND user_type = 'Staff' AND staff_role = 'Coach' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = 'P2002', MESSAGE = 'Coach not found.';
        END IF;
    END IF;

    SELECT * INTO v_court FROM facility_court WHERE court_id = p_court_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2003', MESSAGE = 'Court not found.';
    END IF;
    IF v_court.status <> 'Active' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2004', MESSAGE = 'Court is under maintenance.';
    END IF;

    INSERT INTO booking (
        customer_id, court_id, staff_coach_id, starts_at, ends_at, total_amount, booking_source
    ) VALUES (
        p_customer_id, p_court_id, p_coach_id, v_starts_at, v_ends_at,
        round(v_court.hourly_rate * p_duration_minutes / 60, 2), p_source
    )
    RETURNING * INTO v_booking;

    INSERT INTO payment (booking_id, amount, payment_method)
    VALUES (v_booking.booking_id, v_booking.total_amount, p_payment_method)
    RETURNING * INTO v_payment;

    result := (to_jsonb(v_booking) - 'total_amount')
        || jsonb_build_object(
            'total_amount', v_booking.total_amount::text,
            'operating_date', p_operating_date,
            'payment', (to_jsonb(v_payment) - 'amount' - 'booking_id')
                || jsonb_build_object('amount', v_payment.amount::text)
        );
END;
$$;

CREATE VIEW vw_court_ratings_summary AS
SELECT b.court_id, round(avg(r.rating), 2) AS avg_rating, count(*) AS review_count
FROM review_rating r
JOIN booking b USING (booking_id)
WHERE b.status = 'Completed'
GROUP BY b.court_id;

CREATE VIEW vw_pending_cash_payments AS
SELECT p.payment_id, b.booking_id, b.court_id, b.customer_id, b.starts_at, p.amount
FROM payment p
JOIN booking b USING (booking_id)
WHERE p.payment_method = 'Cash' AND p.payment_status = 'Pending' AND b.status = 'Reserved';

-- migrations/001_customer_sessions.sql

CREATE UNIQUE INDEX user_account_email_lower_unique ON user_account (lower(email));

CREATE TABLE customer_session (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    customer_id integer NOT NULL REFERENCES user_account(user_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);

-- migrations/002_customer_booking_cancellation.sql

CREATE INDEX booking_customer_start_idx
ON booking (customer_id, starts_at DESC, booking_id DESC);

CREATE OR REPLACE FUNCTION fn_sync_booking_on_payment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking_status booking.status%TYPE;
BEGIN
    IF NEW.payment_status = 'Paid' AND OLD.payment_status = 'Pending' THEN
        SELECT status INTO v_booking_status
        FROM booking WHERE booking_id = NEW.booking_id FOR UPDATE;

        IF v_booking_status = 'Cancelled' THEN
            RAISE EXCEPTION USING ERRCODE = 'P2005', MESSAGE = 'Cannot settle a cancelled booking.';
        ELSIF v_booking_status = 'Reserved' THEN
            UPDATE booking SET status = 'Confirmed' WHERE booking_id = NEW.booking_id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- migrations/003_staff_cash_workflow.sql

ALTER TABLE customer_session RENAME TO account_session;
ALTER TABLE account_session RENAME COLUMN customer_id TO user_id;

ALTER TABLE booking
    ALTER COLUMN customer_id DROP NOT NULL,
    ADD COLUMN walk_in_name varchar(100),
    ADD COLUMN walk_in_phone varchar(20),
    ADD COLUMN created_by_staff_id integer REFERENCES user_account(user_id) ON DELETE RESTRICT,
    ADD CONSTRAINT booking_customer_or_walk_in CHECK (
        (customer_id IS NOT NULL AND walk_in_name IS NULL AND walk_in_phone IS NULL)
        OR (customer_id IS NULL AND booking_source = 'WhatsApp/Walk-in'
            AND created_by_staff_id IS NOT NULL AND walk_in_name IS NOT NULL
            AND btrim(walk_in_name) <> ''
            AND (walk_in_phone IS NULL OR walk_in_phone ~ '^[+]92[0-9]{10}$'))
    );

ALTER TABLE payment
    ADD COLUMN received_by_staff_id integer REFERENCES user_account(user_id) ON DELETE RESTRICT,
    ADD CONSTRAINT payment_cash_receiver CHECK (
        received_by_staff_id IS NULL OR (payment_method = 'Cash' AND payment_status = 'Paid')
    );

CREATE FUNCTION require_cash_staff(p_staff_id integer)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM 1 FROM user_account
    WHERE user_id = p_staff_id AND user_type = 'Staff' AND staff_role IN ('Admin', 'FrontDesk')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2010', MESSAGE = 'Cash desk access is required.';
    END IF;
END;
$$;

CREATE PROCEDURE sp_create_reservation(
    IN p_customer_id integer,
    IN p_court_id integer,
    IN p_coach_id integer,
    IN p_operating_date date,
    IN p_start_time time,
    IN p_duration_minutes integer,
    IN p_payment_method varchar,
    IN p_source varchar,
    IN p_staff_id integer,
    IN p_walk_in_name varchar,
    IN p_walk_in_phone varchar,
    OUT result jsonb
)
LANGUAGE plpgsql
SET timezone TO 'UTC'
AS $$
DECLARE
    v_court facility_court%ROWTYPE;
    v_booking booking%ROWTYPE;
    v_payment payment%ROWTYPE;
    v_operating_date date := p_operating_date;
    v_starts_at timestamptz;
    v_ends_at timestamptz;
BEGIN
    IF p_staff_id IS NOT NULL THEN
        PERFORM require_cash_staff(p_staff_id);
        IF p_payment_method IS DISTINCT FROM 'Cash' OR p_source IS DISTINCT FROM 'WhatsApp/Walk-in' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Walk-in bookings use cash.';
        END IF;
    END IF;
    IF p_customer_id IS NULL THEN
        IF p_staff_id IS NULL OR p_walk_in_name IS NULL OR btrim(p_walk_in_name) = ''
            OR char_length(p_walk_in_name) > 100
            OR (p_walk_in_phone IS NOT NULL AND p_walk_in_phone !~ '^[+]92[0-9]{10}$') THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Valid walk-in guest details are required.';
        END IF;
    ELSIF p_walk_in_name IS NOT NULL OR p_walk_in_phone IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Select an existing customer or enter guest details.';
    END IF;

    IF p_duration_minutes IS NULL OR p_duration_minutes NOT IN (60, 90, 120) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid booking duration.';
    END IF;
    IF p_staff_id IS NOT NULL AND p_operating_date IS NULL AND p_start_time IS NULL THEN
        v_starts_at := statement_timestamp();
        v_operating_date := arena_operating_date(v_starts_at);
    ELSE
        IF p_operating_date IS NULL OR p_start_time IS NULL OR p_start_time >= time '24:00' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid booking date or time.';
        END IF;
        v_starts_at := (p_operating_date + p_start_time
            + CASE WHEN p_start_time < time '04:00' THEN interval '1 day' ELSE interval '0' END)
            AT TIME ZONE 'Asia/Karachi';
        IF v_starts_at <= statement_timestamp() THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The booking must start in the future.';
        END IF;
    END IF;
    v_ends_at := v_starts_at + make_interval(mins => p_duration_minutes);
    IF NOT (tstzrange(v_starts_at, v_ends_at, '[)') <@ arena_hours(v_operating_date)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The booking must fit within arena hours.';
    END IF;

    IF p_customer_id IS NOT NULL THEN
        PERFORM 1 FROM user_account
        WHERE user_id = p_customer_id AND user_type = 'Customer' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = 'P2001', MESSAGE = 'Customer not found.';
        END IF;
    END IF;
    IF p_coach_id IS NOT NULL THEN
        PERFORM 1 FROM user_account
        WHERE user_id = p_coach_id AND user_type = 'Staff' AND staff_role = 'Coach' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = 'P2002', MESSAGE = 'Coach not found.';
        END IF;
    END IF;
    SELECT * INTO v_court FROM facility_court WHERE court_id = p_court_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2003', MESSAGE = 'Court not found.';
    END IF;
    IF v_court.status <> 'Active' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2004', MESSAGE = 'Court is under maintenance.';
    END IF;

    INSERT INTO booking (
        customer_id, court_id, staff_coach_id, starts_at, ends_at, total_amount, booking_source,
        created_by_staff_id, walk_in_name, walk_in_phone
    ) VALUES (
        p_customer_id, p_court_id, p_coach_id, v_starts_at, v_ends_at,
        round(v_court.hourly_rate * p_duration_minutes / 60, 2), p_source,
        p_staff_id, p_walk_in_name, p_walk_in_phone
    )
    RETURNING * INTO v_booking;

    INSERT INTO payment (booking_id, amount, payment_method)
    VALUES (v_booking.booking_id, v_booking.total_amount, p_payment_method)
    RETURNING * INTO v_payment;

    result := (to_jsonb(v_booking) - 'total_amount')
        || jsonb_build_object(
            'total_amount', v_booking.total_amount::text,
            'operating_date', v_operating_date,
            'payment', (to_jsonb(v_payment) - 'amount' - 'booking_id' - 'received_by_staff_id')
                || jsonb_build_object('amount', v_payment.amount::text)
        );
END;
$$;

CREATE OR REPLACE PROCEDURE sp_create_booking_with_payment(
    IN p_customer_id integer,
    IN p_court_id integer,
    IN p_coach_id integer,
    IN p_operating_date date,
    IN p_start_time time,
    IN p_duration_minutes integer,
    IN p_payment_method varchar,
    IN p_source varchar,
    OUT result jsonb
)
LANGUAGE plpgsql
AS $$
BEGIN
    CALL sp_create_reservation(
        p_customer_id, p_court_id, p_coach_id, p_operating_date, p_start_time,
        p_duration_minutes, p_payment_method, p_source, NULL, NULL, NULL, result
    );
    result := result - ARRAY['created_by_staff_id', 'walk_in_name', 'walk_in_phone'];
END;
$$;

CREATE FUNCTION fn_settle_cash_payment(p_staff_id integer, p_payment_id integer)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
    v_payment payment%ROWTYPE;
    v_booking_status booking.status%TYPE;
BEGIN
    PERFORM require_cash_staff(p_staff_id);

    -- Match customer cancellation and the payment trigger's payment-before-booking lock order.
    SELECT * INTO v_payment FROM payment WHERE payment_id = p_payment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2011', MESSAGE = 'Payment not found.';
    END IF;
    IF v_payment.payment_method <> 'Cash' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2012', MESSAGE = 'Only cash payments can be settled here.';
    END IF;

    SELECT status INTO v_booking_status FROM booking WHERE booking_id = v_payment.booking_id FOR UPDATE;
    IF v_booking_status = 'Cancelled' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2005', MESSAGE = 'Cannot settle a cancelled booking.';
    END IF;
    IF v_payment.payment_status = 'Pending' THEN
        IF v_booking_status <> 'Reserved' THEN
            RAISE EXCEPTION USING ERRCODE = 'P2013', MESSAGE = 'The booking is no longer reserved.';
        END IF;
        UPDATE payment
        SET payment_status = 'Paid', payment_date = (statement_timestamp() AT TIME ZONE 'Asia/Karachi')::date,
            received_by_staff_id = p_staff_id
        WHERE payment_id = p_payment_id
        RETURNING * INTO v_payment;
        SELECT status INTO v_booking_status FROM booking WHERE booking_id = v_payment.booking_id;
    END IF;

    RETURN (to_jsonb(v_payment) - 'amount')
        || jsonb_build_object('amount', v_payment.amount::text, 'booking_status', v_booking_status);
END;
$$;

-- migrations/004_verified_reviews.sql

CREATE FUNCTION fn_complete_booking(p_staff_id integer, p_booking_id integer)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking booking%ROWTYPE;
BEGIN
    PERFORM require_cash_staff(p_staff_id);

    SELECT * INTO v_booking FROM booking WHERE booking_id = p_booking_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2020', MESSAGE = 'Booking not found.';
    END IF;

    IF v_booking.status <> 'Completed' THEN
        IF v_booking.status <> 'Confirmed' OR v_booking.ends_at > statement_timestamp() THEN
            RAISE EXCEPTION USING ERRCODE = 'P2023', MESSAGE = 'Only a confirmed booking that has ended can be completed.';
        END IF;
        UPDATE booking SET status = 'Completed' WHERE booking_id = p_booking_id
        RETURNING * INTO v_booking;
    END IF;

    RETURN jsonb_build_object('booking_id', v_booking.booking_id, 'status', v_booking.status);
END;
$$;

CREATE FUNCTION fn_submit_verified_review(
    p_customer_id integer, p_booking_id integer, p_rating smallint, p_comment text
)
RETURNS review_rating
LANGUAGE plpgsql
AS $$
DECLARE
    v_booking_status booking.status%TYPE;
    v_review review_rating%ROWTYPE;
BEGIN
    SELECT b.status INTO v_booking_status
    FROM booking b JOIN user_account u ON u.user_id = b.customer_id
    WHERE b.booking_id = p_booking_id AND b.customer_id = p_customer_id AND u.user_type = 'Customer'
    FOR SHARE OF b, u;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2020', MESSAGE = 'Booking not found.';
    END IF;
    IF v_booking_status <> 'Completed' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2021', MESSAGE = 'Only completed bookings can be reviewed.';
    END IF;
    IF char_length(p_comment) > 1000 THEN
        RAISE EXCEPTION USING ERRCODE = 'P2024', MESSAGE = 'A review comment can contain up to 1,000 characters.';
    END IF;

    INSERT INTO review_rating (booking_id, rating, comment)
    VALUES (p_booking_id, p_rating, p_comment)
    ON CONFLICT (booking_id) DO NOTHING
    RETURNING * INTO v_review;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2022', MESSAGE = 'This booking already has a review.';
    END IF;
    RETURN v_review;
END;
$$;

-- migrations/005_cancelled_booking_cleanup.sql

CREATE FUNCTION fn_delete_cancelled_booking(p_staff_id integer, p_booking_id integer)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    v_payment_id payment.payment_id%TYPE;
    v_payment_status payment.payment_status%TYPE;
    v_booking_status booking.status%TYPE;
BEGIN
    PERFORM require_cash_staff(p_staff_id);

    -- Match cash settlement and customer cancellation's payment-before-booking lock order.
    SELECT payment_id, payment_status INTO v_payment_id, v_payment_status
    FROM payment WHERE booking_id = p_booking_id FOR UPDATE;

    SELECT status INTO v_booking_status FROM booking WHERE booking_id = p_booking_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P2020', MESSAGE = 'Booking not found.';
    END IF;
    IF v_booking_status <> 'Cancelled' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2030', MESSAGE = 'Only cancelled bookings can be deleted.';
    END IF;
    IF v_payment_status = 'Paid' THEN
        RAISE EXCEPTION USING ERRCODE = 'P2031', MESSAGE = 'Bookings with a paid payment cannot be deleted.';
    END IF;

    DELETE FROM payment WHERE payment_id = v_payment_id AND payment_status = 'Pending';
    DELETE FROM booking WHERE booking_id = p_booking_id;
EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
    RAISE EXCEPTION USING ERRCODE = 'P2032', MESSAGE = 'This booking has linked records that prevent deletion.';
END;
$$;

COMMIT;
