BEGIN;

INSERT INTO facility_court (court_name, sport_type, hourly_rate)
VALUES
    ('Padel Court 1', 'Padel', 6000),
    ('Padel Court 2', 'Padel', 6000),
    ('Futsal Arena', 'Futsal', 4500),
    ('Indoor Cricket Pitch', 'Cricket', 4000),
    ('Tennis Court', 'Tennis', 3500);

COMMIT;
