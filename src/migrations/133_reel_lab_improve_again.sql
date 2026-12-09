-- 133_reel_lab_improve_again.sql
-- "Improve these hooks again" in the Reel Lab: a run can start from an
-- earlier run's result. The worker then gets that run's hooks with their
-- hookscore.py breakdown, so the writer fixes what scored weak instead of
-- starting over blind.

ALTER TABLE reel_lab_runs ADD COLUMN previous_run_id INTEGER REFERENCES reel_lab_runs(id) ON DELETE SET NULL;
