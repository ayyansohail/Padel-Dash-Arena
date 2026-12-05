BEGIN;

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
