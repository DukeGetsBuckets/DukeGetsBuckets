-- Live answer counts. aid = -1 records a dive that ended without a valid answer.
CREATE TABLE IF NOT EXISTS answer_counts (
  qid TEXT NOT NULL,
  aid INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (qid, aid)
);
