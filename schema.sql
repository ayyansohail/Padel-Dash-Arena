BEGIN;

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

COMMIT;
