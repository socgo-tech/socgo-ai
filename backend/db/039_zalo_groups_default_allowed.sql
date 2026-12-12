-- Default all newly synced Zalo groups to 'allowed' (Cho đăng)
-- and migrate any legacy 'confirm' rows to 'allowed'.
ALTER TABLE zalo_groups
  ALTER COLUMN post_permission SET DEFAULT 'allowed';

UPDATE zalo_groups
SET post_permission = 'allowed',
    updated_at = NOW()
WHERE post_permission = 'confirm';
