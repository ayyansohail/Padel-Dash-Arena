BEGIN;

INSERT INTO facility_court (court_name, sport_type, hourly_rate)
VALUES
    ('Padel Court 1', 'Padel', 6000),
    ('Padel Court 2', 'Padel', 6000),
    ('Futsal Arena', 'Futsal', 4500),
    ('Indoor Cricket Pitch', 'Cricket', 4000),
    ('Tennis Court', 'Tennis', 3500),
    ('Padel Court 3', 'Padel', 6000),
    ('Padel Court 4', 'Padel', 6000)
ON CONFLICT (court_name) DO NOTHING;

INSERT INTO equipment (court_id, item_name, stock_qty, rental_rate, is_included)
SELECT c.court_id, gear.item_name, gear.stock_qty, gear.rental_rate, gear.is_included
FROM (VALUES
    ('Padel Court 1', 'Padel Rackets', 4, 0, true),
    ('Padel Court 1', 'Padel Balls', 6, 0, true),
    ('Padel Court 2', 'Padel Rackets', 4, 0, true),
    ('Padel Court 2', 'Padel Balls', 6, 0, true),
    ('Padel Court 3', 'Padel Rackets', 4, 0, true),
    ('Padel Court 3', 'Padel Balls', 6, 0, true),
    ('Padel Court 4', 'Padel Rackets', 4, 0, true),
    ('Padel Court 4', 'Padel Balls', 6, 0, true),
    ('Futsal Arena', 'Futsal Bibs', 12, 250, false),
    ('Indoor Cricket Pitch', 'Cricket Bats', 4, 300, false),
    ('Tennis Court', 'Tennis Rackets', 4, 350, false)
) AS gear(court_name, item_name, stock_qty, rental_rate, is_included)
JOIN facility_court c USING (court_name)
ON CONFLICT (court_id, item_name) DO NOTHING;

INSERT INTO user_account (full_name, email, phone, password_hash, user_type, staff_role)
VALUES
    ('Demo Coach One', 'demo-coach-one@example.test', '+923000000301', 'login-disabled', 'Staff', 'Coach'),
    ('Demo Coach Two', 'demo-coach-two@example.test', '+923000000302', 'login-disabled', 'Staff', 'Coach'),
    ('Demo Front Desk', 'demo-front-desk@example.test', '+923000000310', 'login-disabled', 'Staff', 'FrontDesk'),
    ('Demo WhatsApp Customer', 'demo-whatsapp-customer@example.test', '+923000000311', 'login-disabled', 'Customer', NULL),
    ('Demo Returning Player', 'demo-returning-player@example.test', '+923000000312', 'login-disabled', 'Customer', NULL)
ON CONFLICT DO NOTHING;

-- Set operating dates relative to the first seed run in Karachi.
WITH demo_day AS (
    SELECT (statement_timestamp() AT TIME ZONE 'Asia/Karachi')::date AS today
), slots AS (
    SELECT slot.*, day.today, day.today + slot.day_offset AS operating_date
    FROM demo_day day
    CROSS JOIN (VALUES
        ('Padel Court 3', NULL, 'Demo Walk-in Guest', 'demo-coach-one@example.test',
            1, time '18:00', 60, 'Reserved', 'Pending', NULL, NULL),
        ('Padel Court 4', 'demo-whatsapp-customer@example.test', NULL, 'demo-coach-two@example.test',
            1, time '23:30', 90, 'Confirmed', 'Paid', NULL, NULL),
        ('Padel Court 3', 'demo-returning-player@example.test', NULL, NULL,
            -2, time '18:00', 60, 'Completed', 'Paid', 5, 'The court and included rackets were ready on arrival.'),
        ('Padel Court 4', 'demo-returning-player@example.test', NULL, NULL,
            -1, time '20:00', 120, 'Completed', 'Paid', 4, 'The evening session ran on time and the court was clean.')
    ) AS slot(court_name, customer_email, guest_name, coach_email, day_offset, local_start,
              duration_minutes, booking_status, payment_status, rating, comment)
), prepared AS (
    SELECT c.court_id, customer.user_id AS customer_id, desk.user_id AS staff_id,
           coach.user_id AS coach_id, s.guest_name, s.booking_status, s.payment_status, s.rating, s.comment,
           (s.operating_date + s.local_start) AT TIME ZONE 'Asia/Karachi' AS starts_at,
           make_interval(mins => s.duration_minutes) AS duration,
           round(c.hourly_rate * s.duration_minutes / 60, 2) AS total_amount,
           CASE WHEN s.payment_status = 'Paid' THEN LEAST(s.operating_date, s.today) END AS paid_on
    FROM slots s
    JOIN facility_court c USING (court_name)
    JOIN user_account desk ON desk.email = 'demo-front-desk@example.test'
        AND desk.user_type = 'Staff' AND desk.staff_role = 'FrontDesk' AND desk.password_hash = 'login-disabled'
    LEFT JOIN user_account customer ON customer.email = s.customer_email
        AND customer.user_type = 'Customer' AND customer.password_hash = 'login-disabled'
    LEFT JOIN user_account coach ON coach.email = s.coach_email
        AND coach.user_type = 'Staff' AND coach.staff_role = 'Coach' AND coach.password_hash = 'login-disabled'
    WHERE (s.customer_email IS NULL OR customer.user_id IS NOT NULL)
      AND (s.day_offset < 0 OR c.status = 'Active')
), inserted_bookings AS (
    INSERT INTO booking (
        court_id, customer_id, staff_coach_id, created_by_staff_id, walk_in_name,
        starts_at, ends_at, total_amount, booking_source, status
    )
    SELECT d.court_id, d.customer_id, d.coach_id, d.staff_id, d.guest_name,
           d.starts_at, d.starts_at + d.duration, d.total_amount, 'WhatsApp/Walk-in', d.booking_status
    FROM prepared d
    WHERE NOT EXISTS (
        SELECT 1 FROM booking b
        WHERE b.created_by_staff_id = d.staff_id AND b.court_id = d.court_id
          AND b.customer_id IS NOT DISTINCT FROM d.customer_id
          AND b.walk_in_name IS NOT DISTINCT FROM d.guest_name
    )
    ON CONFLICT DO NOTHING
    RETURNING booking_id, court_id, customer_id, walk_in_name, status, total_amount
), new_demo_bookings AS (
    SELECT b.booking_id, b.status, b.total_amount, d.staff_id, d.payment_status, d.paid_on, d.rating, d.comment
    FROM inserted_bookings b
    JOIN prepared d ON d.court_id = b.court_id
       AND d.customer_id IS NOT DISTINCT FROM b.customer_id
       AND d.guest_name IS NOT DISTINCT FROM b.walk_in_name
), inserted_payments AS (
    INSERT INTO payment (booking_id, amount, payment_method, payment_status, payment_date, received_by_staff_id)
    SELECT booking_id, total_amount, 'Cash', payment_status, paid_on,
           CASE WHEN payment_status = 'Paid' THEN staff_id END
    FROM new_demo_bookings
    RETURNING booking_id
)
INSERT INTO review_rating (booking_id, rating, comment)
SELECT b.booking_id, b.rating, b.comment
FROM new_demo_bookings b JOIN inserted_payments p USING (booking_id)
WHERE b.status = 'Completed' AND b.rating IS NOT NULL;

COMMIT;
