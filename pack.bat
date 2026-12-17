@echo off
chcp 65001 >nul
REM ============================================================
REM 墨韵诗心 · 打包脚本（生成两个可分享的压缩包）
REM   1) 代码包：源码 + .env.example 模板，绝不含 .env / 密钥
REM   2) 数据包：MySQL 数据 + 向量缓存，不含任何配置密钥
REM 排除：node_modules、.next、.git、缓存、运行期产物
REM ============================================================

cd /d "%~dp0"
set CODE_OUT=..\墨韵诗心-代码包.zip
set DATA_OUT=..\墨韵诗心-数据包.zip

echo 正在生成代码包：%CODE_OUT%
tar -a -c -f "%CODE_OUT%" ^
  --exclude=node_modules ^
  --exclude=.env ^
  --exclude=*/.env ^
  --exclude=.next ^
  --exclude=.git ^
  --exclude=__pycache__ ^
  --exclude=*.pyc ^
  --exclude=data/_shots ^
  --exclude=public/creations ^
  --exclude=tsconfig.tsbuildinfo ^
  --exclude=data/ai_poetry.sql ^
  --exclude=data/vectors.bin ^
  --exclude=data/vectors.meta.json ^
  .
if errorlevel 1 goto :fail

echo 正在生成数据包：%DATA_OUT%
echo （含数据库 1.8GB + 向量 672MB，压缩需 3-8 分钟）
if not exist "data\ai_poetry.sql" (
    echo [错误] 缺少 data\ai_poetry.sql，请先执行 mysqldump 导出
    goto :fail
)
tar -a -c -f "%DATA_OUT%" ^
  data\ai_poetry.sql ^
  data\vectors.bin ^
  data\vectors.meta.json
if errorlevel 1 goto :fail

echo.
echo ========================================
echo   打包完成
echo   代码包：%CODE_OUT%
echo   数据包：%DATA_OUT%
echo ========================================
echo.
echo 对方收到后：
echo   1. 两个包解压到同一目录
echo   2. 复制 .env.example 为 .env 并填入自己的密钥
echo   3. 双击 setup.bat 初始化
echo   4. python run.py 启动
echo.
pause
exit /b 0

:fail
echo.
echo [错误] 打包失败
pause
exit /b 1
