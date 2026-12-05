BEGIN;

INSERT INTO facility_court (court_name, sport_type, hourly_rate)
VALUES
    ('Padel Court 1', 'Padel', 6000),
    ('Padel Court 2', 'Padel', 6000),
    ('Futsal Arena', 'Futsal', 4500),
    ('Indoor Cricket Pitch', 'Cricket', 4000),
    ('Tennis Court', 'Tennis', 3500)
ON CONFLICT (court_name) DO NOTHING;

INSERT INTO equipment (court_id, item_name, stock_qty, rental_rate, is_included)
SELECT c.court_id, gear.item_name, gear.stock_qty, gear.rental_rate, gear.is_included
FROM (VALUES
    ('Padel Court 1', 'Padel Rackets', 4, 0, true),
    ('Padel Court 1', 'Padel Balls', 6, 0, true),
    ('Padel Court 2', 'Padel Rackets', 4, 0, true),
    ('Padel Court 2', 'Padel Balls', 6, 0, true),
    ('Futsal Arena', 'Futsal Bibs', 12, 250, false),
    ('Indoor Cricket Pitch', 'Cricket Bats', 4, 300, false),
    ('Tennis Court', 'Tennis Rackets', 4, 350, false)
) AS gear(court_name, item_name, stock_qty, rental_rate, is_included)
JOIN facility_court c USING (court_name)
ON CONFLICT (court_id, item_name) DO NOTHING;

INSERT INTO user_account (full_name, email, phone, password_hash, user_type, staff_role)
VALUES
    ('Demo Coach One', 'demo-coach-one@example.test', '+923000000301', 'login-disabled', 'Staff', 'Coach'),
    ('Demo Coach Two', 'demo-coach-two@example.test', '+923000000302', 'login-disabled', 'Staff', 'Coach')
ON CONFLICT DO NOTHING;

COMMIT;
