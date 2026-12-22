# -*- coding: utf-8 -*-
"""
本地开源图生视频服务（可选，需 NVIDIA GPU；与智谱视频 API 同构契约）
- 引擎：Diffusers + CogVideoX-2B / CogVideoX-2B-I2V（Apache-2.0）
- 端口：8103，供 Next.js /api/poem-video 在 VIDEO_PROVIDER=local 时调用
- 契约（与智谱对齐，上层路由零分支）：
    GET  /health                 -> {ok, video, model, loaded, cuda}
    POST /videos/generations     -> {id}（异步提交）
    GET  /async-result/<id>      -> {task_status, video_result:[{url, cover_image_url}], error}
    GET  /files/<name>           -> 生成的 mp4

显存适配（RTX 4060 Laptop 8GB 等）：
- 默认 float16 + enable_model_cpu_offload()，把部分 submodule 卸载到 CPU，
  牺牲速度换取 8GB 显存可跑；如需更快且有 ≥12GB 显存可设 LOCAL_CPU_OFFLOAD=0。
- 任务用单 worker 串行执行，避免多任务争抢同一块显存。

首次运行会从 HuggingFace 下载模型权重（约 4–10GB，需联网），之后可离线。
"""
from __future__ import annotations

import base64
import io
import os
import queue
import threading
import uuid
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

PORT = int(os.environ.get("LOCAL_VIDEO_PORT", "8103"))
ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = Path(os.environ.get("LOCAL_VIDEO_OUT", str(ROOT / "public" / "creations" / "local")))
OUT_DIR.mkdir(parents=True, exist_ok=True)

# 模型 ID：图生视频用 I2V 变体，纯文生视频用基础变体
MODEL_I2V = os.environ.get("LOCAL_HF_I2V_MODEL", "THUDM/CogVideoX-2b-I2V")
MODEL_T2V = os.environ.get("LOCAL_HF_T2V_MODEL", "THUDM/CogVideoX-2b")
DEFAULT_MODEL = os.environ.get("LOCAL_VIDEO_MODEL", "cogvideox-2b-i2v")
NUM_FRAMES = int(os.environ.get("LOCAL_VIDEO_FRAMES", "49"))
NUM_STEPS = int(os.environ.get("LOCAL_VIDEO_STEPS", "50"))
CPU_OFFLOAD = os.environ.get("LOCAL_CPU_OFFLOAD", "1") != "0"

app = Flask(__name__)
_pipe = None
_pipe_key: str | None = None
_load_lock = threading.Lock()
_jobs: dict[str, dict] = {}
_job_queue: queue.Queue[str] = queue.Queue()


def _deps_ok() -> tuple[bool, str]:
    try:
        import torch  # noqa: F401
        import diffusers  # noqa: F401
        import transformers  # noqa: F401
        import accelerate  # noqa: F401
        import imageio_ffmpeg  # noqa: F401
    except Exception as e:  # noqa: BLE001
        return False, f"缺少依赖：{type(e).__name__}（请安装 requirements-video.txt）"
    import torch

    if not torch.cuda.is_available():
        return False, "未检测到可用的 CUDA GPU，本地视频生成需要 NVIDIA 显卡"
    return True, ""


def _load_pipeline(kind: str):
    """按任务类型懒加载对应 pipeline，进程内复用，避免每次重新读权重"""
    global _pipe, _pipe_key
    import torch
    from diffusers import CogVideoXImageToVideoPipeline, CogVideoXPipeline

    key = kind
    if _pipe is not None and _pipe_key == key:
        return _pipe
    with _load_lock:
        if _pipe is not None and _pipe_key == key:
            return _pipe
        # 切换 I2V/T2V 时释放旧模型，避免 8GB 显存被两份权重占满
        if _pipe is not None:
            del _pipe
            import gc
            gc.collect()
            torch.cuda.empty_cache()
        model_id = MODEL_I2V if kind == "i2v" else MODEL_T2V
        cls = CogVideoXImageToVideoPipeline if kind == "i2v" else CogVideoXPipeline
        pipe = cls.from_pretrained(model_id, torch_dtype=torch.float16)
        if CPU_OFFLOAD:
            pipe.enable_model_cpu_offload()
        else:
            pipe.to("cuda")
        if hasattr(pipe, "enable_vae_slicing"):
            pipe.enable_vae_slicing()
        _pipe = pipe
        _pipe_key = key
        return _pipe


def _load_image(data_url: str):
    """把前端传入的 data URL 或公网图片地址转为 PIL.Image"""
    from PIL import Image

    if data_url.startswith("data:image/"):
        raw = base64.b64decode(data_url.split(",", 1)[1])
        return Image.open(io.BytesIO(raw)).convert("RGB")
    import urllib.request

    with urllib.request.urlopen(data_url, timeout=20) as r:
        return Image.open(io.BytesIO(r.read())).convert("RGB")


def _worker() -> None:
    while True:
        job_id = _job_queue.get()
        job = _jobs.get(job_id)
        if not job:
            _job_queue.task_done()
            continue
        try:
            kind = "i2v" if job.get("image") else "t2v"
            pipe = _load_pipeline(kind)
            kwargs = {
                "prompt": job["prompt"],
                "num_frames": NUM_FRAMES,
                "num_inference_steps": NUM_STEPS,
                "guidance_scale": 6.0,
            }
            if kind == "i2v":
                kwargs["image"] = _load_image(job["image"])
            result = pipe(**kwargs)
            frames = result.frames[0] if isinstance(result.frames, list) else result.frames
            from diffusers.utils import export_to_video

            name = f"{job_id}.mp4"
            export_to_video(frames, str(OUT_DIR / name), fps=8)
            job["status"] = "SUCCESS"
            job["video_result"] = [{"url": f"http://127.0.0.1:{PORT}/files/{name}", "cover_image_url": ""}]
        except Exception as e:  # noqa: BLE001
            job["status"] = "FAIL"
            job["error"] = {"message": f"{type(e).__name__}: {e}"}
        finally:
            _job_queue.task_done()


threading.Thread(target=_worker, daemon=True).start()


@app.get("/health")
def health():
    ok, reason = _deps_ok()
    import torch

    return jsonify({
        "ok": True,
        "video": ok,
        "provider": "local-cogvideox",
        "model": DEFAULT_MODEL,
        "loaded": _pipe is not None,
        "loadedKind": _pipe_key,
        "cuda": torch.cuda.is_available() if ok else False,
        "reason": reason,
    })


@app.post("/videos/generations")
def generate():
    ok, reason = _deps_ok()
    if not ok:
        return jsonify({"error": {"message": reason}}), 503
    body = request.get_json(silent=True) or {}
    prompt = str(body.get("prompt") or "").strip()
    if not prompt:
        return jsonify({"error": {"message": "缺少 prompt"}}), 400
    image = body.get("image_url") or ""
    if image and not (image.startswith("data:image/") or image.startswith("https://") or image.startswith("http://")):
        return jsonify({"error": {"message": "image_url 格式不支持"}}), 400

    job_id = uuid.uuid4().hex[:16]
    _jobs[job_id] = {"status": "PROCESSING", "prompt": prompt[:1200], "image": image}
    _job_queue.put(job_id)
    return jsonify({"id": job_id})


@app.get("/async-result/<job_id>")
def async_result(job_id: str):
    job = _jobs.get(job_id)
    if not job:
        return jsonify({"error": {"message": "任务不存在"}}), 404
    resp = {"task_status": job["status"]}
    if job["status"] == "SUCCESS":
        resp["video_result"] = job["video_result"]
    elif job["status"] == "FAIL":
        resp["error"] = job.get("error")
    return jsonify(resp)


@app.get("/files/<name>")
def serve_file(name: str):
    # 只允许访问本服务生成的 mp4，防止路径穿越
    if "/" in name or "\\" in name or not name.endswith(".mp4"):
        return jsonify({"error": "非法文件名"}), 400
    return send_from_directory(str(OUT_DIR), name, mimetype="video/mp4")


if __name__ == "__main__":
    print(f"Local video service on http://127.0.0.1:{PORT}  model={DEFAULT_MODEL}")
    app.run(host="127.0.0.1", port=PORT, threaded=True)
