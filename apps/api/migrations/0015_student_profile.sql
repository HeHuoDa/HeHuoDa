-- 学生个人补充资料（学院、专业、班级）；与学校加密资料 campus_profiles 分开保存，
-- 校园认证刷新不覆盖用户填的资料。纯新增表，不修改 0001-0014 任何结构或数据。
CREATE TABLE user_student_profiles (
 user_id text PRIMARY KEY REFERENCES users(id),
 college_id text,
 major text,
 class_name text,
 updated_at timestamptz NOT NULL DEFAULT now()
);
