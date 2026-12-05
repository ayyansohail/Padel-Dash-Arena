BEGIN;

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

COMMIT;
