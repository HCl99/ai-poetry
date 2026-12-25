# -*- coding: utf-8 -*-
"""数据脚本共用的 MySQL 连接配置。

优先级：进程环境变量 > 项目根目录 .env > 默认值。
真实口令只保存在 .env（已在 .gitignore 中忽略），不要写进源码或文档。

用法::

    from db_config import connect
    conn = connect()              # 读取 .env / 环境变量
    conn = connect(autocommit=False)
"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read_env() -> dict:
    """解析项目根目录的 .env（KEY=VALUE，忽略注释与空行）。"""
    cfg: dict = {}
    env_file = ROOT / ".env"
    if not env_file.exists():
        return cfg
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        cfg[key.strip()] = val.strip()
    return cfg


def db_config() -> dict:
    """返回 pymysql.connect 可直接展开的连接参数。"""
    cfg = read_env()

    def pick(name: str, default: str) -> str:
        return os.getenv(name) or cfg.get(name) or default

    return dict(
        host=pick("MYSQL_HOST", "127.0.0.1"),
        port=int(pick("MYSQL_PORT", "3306")),
        user=pick("MYSQL_USER", "root"),
        password=pick("MYSQL_PASSWORD", ""),
        database=pick("MYSQL_DATABASE", "ai_poetry"),
        charset="utf8mb4",
    )


def connect(**overrides):
    """建立 pymysql 连接；overrides 可覆盖任意连接参数（如 autocommit=False）。"""
    import pymysql

    params = {**db_config(), **overrides}
    return pymysql.connect(**params)
