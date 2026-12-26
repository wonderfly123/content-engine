-- Removes the two tables that held people's mobile numbers and the brands each number reached.
-- Run after the code that stops reading them is live. Safe to run again.
DROP TABLE IF EXISTS member_phone_brands;
DROP TABLE IF EXISTS member_phones;
