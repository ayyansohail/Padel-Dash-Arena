BEGIN;

INSERT INTO user_account (full_name, email, phone, password_hash, user_type)
VALUES ('Demo Customer', 'customer@example.test', '+923000000001', 'login-disabled', 'Customer');

INSERT INTO facility_court (court_name, sport_type, hourly_rate)
VALUES
    ('Padel Court 1', 'Padel', 6000),
    ('Padel Court 2', 'Padel', 6000),
    ('Futsal Arena', 'Futsal', 4500),
    ('Indoor Cricket Pitch', 'Cricket', 4000),
    ('Tennis Court', 'Tennis', 3500);

COMMIT;
