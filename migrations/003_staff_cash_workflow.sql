BEGIN;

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

COMMIT;
