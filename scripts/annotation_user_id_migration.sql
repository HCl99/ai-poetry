-- 注解日志增加 user_id，实现严格个人口径
--
-- 应用侧 lib/annotationLog.ts 会在首次读写时用 information_schema 检查并幂等补列/回填，
-- 因此只导入旧版 ai_poetry.sql 的评审环境不执行本脚本也能跑通。
-- 本脚本供 DBA 预先迁移 / 审阅口径使用，可重复执行。

ALTER TABLE annotation_logs
  ADD COLUMN user_id CHAR(36) NULL AFTER id;

CREATE INDEX idx_al_user_created ON annotation_logs (user_id, created_at);

-- 回填：同一首诗、且发生在对应用户「annotate」历史前 10 分钟内的日志才归属该用户。
-- 无法唯一归属的保持 NULL，不参与周报统计。
UPDATE annotation_logs al
SET user_id = (
  SELECT h.user_id
  FROM histories h
  WHERE h.action_type = 'annotate'
    AND h.target_id = al.poem_id
    AND h.created_at BETWEEN DATE_SUB(al.created_at, INTERVAL 10 MINUTE) AND al.created_at
  ORDER BY h.created_at DESC
  LIMIT 1
)
WHERE al.user_id IS NULL AND al.poem_id IS NOT NULL;
