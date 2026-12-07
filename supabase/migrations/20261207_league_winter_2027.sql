-- Thursday Night League, winter 2027 (decided by Jerrod 2026-12-07).
-- 8 Thursdays Jan 7 to Feb 25, 2027, 5:30 + 7:30 PM, $25 a player a night
-- ($20 bay, $5 pot). Founders + the 7 fall players Wed 12/9 9 AM, members
-- Fri 12/11, everyone Mon 12/14, signup closes end of Mon 1/4/2027.
--
-- The fall 2026 row (called off, 3 teams) keeps its teams and weeks under a
-- new slug, and a fresh row takes the "thursday-night" slug the code reads.
-- Run as one transaction.
begin;

update public.leagues set slug = 'thursday-night-fall-2026', active = false
where id = '04287887-e723-4d7a-9429-e4b6e993ae61';

with fall as (
  select * from public.leagues where id = '04287887-e723-4d7a-9429-e4b6e993ae61'
), winter as (
  insert into public.leagues (
    name, slug, description, format, active, day_of_week, start_time, duration_minutes,
    starts_on, ends_on, skip_dates, tee_times, teams_per_tee_time, max_players,
    price_per_session, prize_pool_per_session, signup_closes_on,
    founders_opens_at, members_opens_at, public_opens_at, preview_user_ids
  )
  select
    'Thursday Night League', 'thursday-night',
    'Two-person teams, everyone plays their own ball, A/B match play. 9 holes on a different course every week, Thursday nights at 5:30 or 7:30. Eight weeks, January 7 to February 25, 2027.',
    fall.format, true, 4, '17:30', fall.duration_minutes,
    '2027-01-07', '2027-02-25', '{}', fall.tee_times, fall.teams_per_tee_time, fall.max_players,
    25.00, 5.00, '2027-01-04',
    '2026-12-09 14:00:00+00', '2026-12-11 14:00:00+00', '2026-12-14 14:00:00+00',
    fall.preview_user_ids
  from fall
  returning id
)
insert into public.league_weeks (league_id, week_no, play_date, kind, course, nine, holes, cancelled)
select winter.id, v.no, v.d::date, v.kind, v.course, v.nine, '[]'::jsonb, false
from winter, (values
  (1, '2027-01-07', 'learning', 'Payne''s Valley',         'Front 9'),
  (2, '2027-01-14', 'learning', 'Mammoth Dunes',           'Front 9'),
  (3, '2027-01-21', 'match',    'St Andrews (Old Course)', 'Front 9'),
  (4, '2027-01-28', 'match',    'Arcadia Bluffs',          'Front 9'),
  (5, '2027-02-04', 'match',    'Bandon Trails',           'Front 9'),
  (6, '2027-02-11', 'match',    'Streamsong Blue',         'Back 9'),
  (7, '2027-02-18', 'match',    'To be picked',            'Front 9'),
  (8, '2027-02-25', 'finale',   'Pebble Beach',            'Front 9')
) as v(no, d, kind, course, nine);

-- All-bay blocks, 5:00 to 9:45 PM Eastern (EST, UTC-5) each league night,
-- so regular bookings can't take the bays. Same reason text the fall
-- wind-down looks for.
insert into public.blocked_times (bay_id, starts_at, ends_at, reason, indefinite, created_by)
select null, (d || ' 22:00:00+00')::timestamptz, (d::date + 1 || ' 02:45:00+00')::timestamptz, 'Thursday Night League', false, '40ef3d05-369a-4f04-ae2c-5e1bf7dce3f0'::uuid
from unnest(array['2027-01-07','2027-01-14','2027-01-21','2027-01-28','2027-02-04','2027-02-11','2027-02-18','2027-02-25']) as d;

commit;
