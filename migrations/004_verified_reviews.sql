BEGIN;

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

COMMIT;
