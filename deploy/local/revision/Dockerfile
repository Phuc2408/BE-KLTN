# syntax=docker/dockerfile:1
# The academic revision service of the Windows bundle (models/academic-revision),
# run on Linux. The bundle is not in Git; it is passed to the build as the
# named context `bundle` and supplies the service code and spaCy's English
# model. The model weights stay in the bundle and are mounted at run time, and
# the LLM runs in its own container (revision-llm), so this image needs neither
# llama.cpp nor a GPU.
FROM python:3.10.18-slim-bookworm

WORKDIR /app

# torch has its own layer, so a change to requirements.txt does not download it
# again. The Verifier and Detector run on CPU, as in the bundle's own notes.
# The +cpu pin keeps PyPI, which serves torch's own dependencies, from
# supplying the CUDA build.
RUN pip install --no-cache-dir torch==2.11.0+cpu \
      --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple
COPY --from=bundle service/requirements.txt ./service/requirements.txt
RUN pip install --no-cache-dir -r service/requirements.txt \
 && useradd --system --uid 10001 --create-home revision

# spaCy's sentence model, taken from the bundle so the build downloads nothing.
COPY --from=bundle runtime/python/Lib/site-packages/en_core_web_sm /usr/local/lib/python3.10/site-packages/en_core_web_sm
COPY --from=bundle runtime/python/Lib/site-packages/en_core_web_sm-3.8.0.dist-info /usr/local/lib/python3.10/site-packages/en_core_web_sm-3.8.0.dist-info

COPY --from=bundle --chown=revision:revision service ./service
COPY --from=bundle --chown=revision:revision src ./src
COPY --from=bundle --chown=revision:revision configs ./configs
# The Detector's calibration lock, read relative to the working directory.
COPY --from=bundle --chown=revision:revision experiments ./experiments
RUN mkdir -p data && chown revision:revision data

USER revision
# The bundle launcher's settings (service/portable.py), with the LLM reached
# over HTTP instead of a llama-server the service starts itself.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TOKENIZERS_PARALLELISM=false \
    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
    MODEL_PATH="" SUPPORT_MODELS_DIR=/models HF_HOME=/models/hf \
    LLM_BASE_URL=http://revision-llm:8080/v1 LLM_MODEL=qwen2.5-7b-instruct \
    LLM_PARALLEL=4 LLM_TIMEOUT_S=600 LORA_PATH="" \
    WORKFLOW_CONFIG=configs/service_one_pass.yaml \
    VERIFIER_CONFIG=configs/verifier_v2.yaml \
    DETECTOR_CONFIG=configs/academic_agentic.yaml \
    ENABLE_PRIORITY=1 SALVAGE_EDITS=0 \
    VERIFIER_NLI_MODEL=MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli \
    FEEDBACK_PATH=data/feedback.jsonl FEEDBACK_STORE_TEXT=0

EXPOSE 8100
CMD ["python", "-m", "uvicorn", "service.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8100", "--workers", "1", "--no-access-log"]
