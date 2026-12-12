-- Migration 024: allow admins to close a question without answering it
-- Run this in Supabase SQL Editor

alter table questions drop constraint if exists questions_status_check;
alter table questions add constraint questions_status_check
  check (status in ('pending', 'answered', 'dismissed'));
