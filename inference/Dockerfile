FROM python:3.12-slim-bookworm AS source
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates
WORKDIR /src
RUN git init && git fetch --depth=1 https://github.com/ZechengLi19/Uni-Sign.git eed438bcb49e30405cd6ccdfcccca330c134e830 && \
    git checkout FETCH_HEAD -- models.py config.py deformable_attention_2d.py stgcn_layers

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libgl1 libgomp1 && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /opt/clinic
COPY requirements.txt requirements-stage3.txt ./
RUN python -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements-stage3.txt
COPY --from=source /src/*.py ./Uni-Sign/
COPY --from=source /src/stgcn_layers ./Uni-Sign/stgcn_layers/
COPY app.py schemas.py engine.py stage3.py video.py run.sh ./inference/
ENV CLINIC_ROOT=/opt/clinic UNI_SIGN_ROOT=/opt/clinic/Uni-Sign INFERENCE_PROFILE=stage3 \
    MODEL_CHECKPOINT=/weights/csl_clinic_stage3_best.pth PYTHONUNBUFFERED=1
RUN cd Uni-Sign && ../.venv/bin/python -c "import models, cv2, rtmlib, onnxruntime"
EXPOSE 8010
CMD ["bash", "inference/run.sh", "serve-container"]
