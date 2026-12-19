#!/usr/bin/env bash
set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
export CLINIC_ROOT="${CLINIC_ROOT:-$HOME/code/stl/clinic-pose-finetune}"
unisign="${UNI_SIGN_ROOT:-$HOME/models/Uni-Sign}"
python="$CLINIC_ROOT/.venv/bin/python"
extras="$HOME/.local/share/signclinic/inference-py310"
export MODEL_CHECKPOINT="${MODEL_CHECKPOINT:-$CLINIC_ROOT/runs/predicted-gloss-256/control/best.pth}"
if [[ "$MODEL_CHECKPOINT" != /* ]]; then
    export MODEL_CHECKPOINT="$PWD/$MODEL_CHECKPOINT"
fi

if [[ "${1:-}" == install ]]; then
    if [[ "${2:-}" == stage3 ]]; then
        exec uv pip install --python "$python" -r "$here/requirements-stage3.txt"
    fi
    exec uv pip install --python "$python" --target "$extras" -r "$here/requirements.txt"
fi

# Uni-Sign resolves mT5 and the base weights relative to its working directory.
cd -- "$unisign"
export PYTHONPATH="$here/..:$CLINIC_ROOT:$PWD"
if [[ "${INFERENCE_PROFILE:-}" != stage3 ]]; then
    export PYTHONPATH="$PYTHONPATH:$extras"
fi
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 DS_ACCELERATOR=cpu
export TOKENIZERS_PARALLELISM=false PYTHONDONTWRITEBYTECODE=1
export TORCH_HOME="$PWD/pretrained_weight/rtmlib"
export OPENCV_FFMPEG_CAPTURE_OPTIONS='protocol_whitelist;file|format_whitelist;mov,matroska,webm'
cuda_libs=("$CLINIC_ROOT"/.venv/lib/python3.*/site-packages/nvidia/*/lib)
export LD_LIBRARY_PATH="$(IFS=:; printf '%s' "${cuda_libs[*]}")${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

case "${1:-serve}" in
    serve) exec "$python" -m uvicorn inference.app:app --host 127.0.0.1 --port 8010 --workers 1 ;;
    serve-container) exec "$python" -m uvicorn inference.app:app --host 0.0.0.0 --port 8010 --workers 1 ;;
    test) shift; exec "$python" -m pytest -p no:cacheprovider "$here/tests" "$@" ;;
    lint)
        cd -- "$here/.."
        "$python" -m ruff check --no-cache --target-version py310 --select E,F,I,UP,B --line-length 100 "$here"
        exec "$python" -m ruff format --no-cache --check --target-version py310 --line-length 100 "$here" ;;
    *) echo "Usage: $0 {install|serve|test|lint}" >&2; exit 2 ;;
esac
