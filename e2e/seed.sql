-- 最小 E2E 种子数据：只覆盖周报 / RBAC / 帖子审核闭环，不依赖 1.8GB 语料包
-- 时间统一取 NOW()，保证永远落在「本周」内（CI 每天重跑也稳定）
-- 主键使用 900001+ 段，避免与既有演示库的低 ID 冲突
-- 重复执行时用 ON DUPLICATE KEY UPDATE 刷新 created_at，避免跨周后本地库残留上周数据

INSERT INTO users (id, email, username, name, password_hash, role, status, stage, goal, onboarded, created_at) VALUES
('223a3980-4626-49cf-a060-9715e73f3f7f', 'test@poetry.ai', 'test', '诗心客', '$2a$10$P7zKZWmoD1yrUgpE16aPo.Bz0RiQxNp3I/Q7r3cSc/pOi96mKIlo6', 'user', 'active', 'junior', 'exam', 1, NOW()),
('3265f750-8579-455a-9de2-a2c6e405c9e0', 'admin@poetry.ai', 'admin', '系统管理员', '$2a$10$NFYnU.VWGSj4d8SjuZg15eribIGGu7./AgDhpsISp0WQfBIMzbvlO', 'admin', 'active', 'junior', 'exam', 1, NOW())
ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash), role=VALUES(role), status=VALUES(status), created_at=NOW();

INSERT INTO poems (id, title, author, dynasty, paragraphs, paragraphs_simp, tags, source_file, created_at) VALUES
('11111111-1111-4111-8111-111111111111', '静夜思', '李白', '唐', JSON_ARRAY('床前明月光','疑是地上霜','举头望明月','低头思故乡'), JSON_ARRAY('床前明月光','疑是地上霜','举头望明月','低头思故乡'), JSON_ARRAY('思乡','月'), NULL, NOW()),
('22222222-2222-4222-8222-222222222222', '山居秋暝', '王维', '唐', JSON_ARRAY('空山新雨后','天气晚来秋','明月松间照','清泉石上流'), JSON_ARRAY('空山新雨后','天气晚来秋','明月松间照','清泉石上流'), JSON_ARRAY('山水','秋'), NULL, NOW())
ON DUPLICATE KEY UPDATE created_at=NOW();

INSERT INTO histories (id, user_id, action_type, target_id, title, detail, is_read, created_at) VALUES
(900001, '223a3980-4626-49cf-a060-9715e73f3f7f', 'annotate', '11111111-1111-4111-8111-111111111111', 'AI注解《静夜思》', '四维度注解 · 知识库检索与引用追溯', 1, NOW()),
(900002, '223a3980-4626-49cf-a060-9715e73f3f7f', 'annotate', '22222222-2222-4222-8222-222222222222', 'AI注解《山居秋暝》', '四维度注解 · 知识库检索与引用追溯', 1, NOW()),
(900003, '223a3980-4626-49cf-a060-9715e73f3f7f', 'recite', '11111111-1111-4111-8111-111111111111', '背诵闯关《静夜思》', '填空 · 答对 3/4 句', 1, NOW()),
(900004, '223a3980-4626-49cf-a060-9715e73f3f7f', 'transfer', '22222222-2222-4222-8222-222222222222', '风格迁移《山居秋暝》', '王维体 · 五言绝句', 1, NOW())
ON DUPLICATE KEY UPDATE created_at=NOW();

INSERT INTO annotation_logs (id, user_id, user_query, poem_id, answer, model, latency_ms, created_at) VALUES
(900001, '223a3980-4626-49cf-a060-9715e73f3f7f', 'annotate:静夜思', '11111111-1111-4111-8111-111111111111', '{"zici":"床前：床前。","diangu":"举头：抬头。","qinggan":"思乡之情。","geli":"押平声韵。"}', 'glm-4-flash', 1200, NOW()),
(900002, '223a3980-4626-49cf-a060-9715e73f3f7f', 'annotate:山居秋暝', '22222222-2222-4222-8222-222222222222', '{"zici":"空山：空旷的山。","diangu":"清泉：山泉。","qinggan":"闲适恬淡。","geli":"押平声韵。"}', 'glm-4-flash', 1300, NOW())
ON DUPLICATE KEY UPDATE created_at=NOW();

INSERT INTO creations (id, user_id, style, input_text, output_text, model, is_public, share_status, created_at) VALUES
(900001, '223a3980-4626-49cf-a060-9715e73f3f7f', 'wangwei', '周末爬山，雨后山林', '空山新雨後，天气晚来秋。', 'glm-4.5-flash', 0, 'private', NOW())
ON DUPLICATE KEY UPDATE created_at=NOW();

INSERT INTO favorites (id, user_id, poem_id, created_at) VALUES
(900001, '223a3980-4626-49cf-a060-9715e73f3f7f', '11111111-1111-4111-8111-111111111111', NOW())
ON DUPLICATE KEY UPDATE created_at=NOW();

INSERT INTO posts (id, user_id, title, content, category, status, created_at) VALUES
(900001, '223a3980-4626-49cf-a060-9715e73f3f7f', 'E2E 待审核帖', '这是一条用于验证先审后发闭环的测试帖子。', '学习心得', 'pending', NOW()),
(900002, '223a3980-4626-49cf-a060-9715e73f3f7f', 'E2E 已通过帖', '这是一条已经通过审核的测试帖子。', '诗词赏析', 'approved', NOW())
ON DUPLICATE KEY UPDATE status=VALUES(status), created_at=NOW();
