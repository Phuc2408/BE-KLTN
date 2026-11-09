FROM python:3.12-slim
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
WORKDIR /app
# torch has its own layer, so editing requirements.txt does not download it again.
# The CUDA wheel pulls in triton (641 MB), which only torch.compile uses; the
# service runs eager inference. It must be removed in the same layer to save space.
RUN pip install --no-cache-dir torch==2.11.0 --index-url ${TORCH_INDEX_URL} \
 && pip uninstall --yes triton
COPY requirements.txt requirements-api.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
 && useradd --system --uid 10001 --create-home ai
COPY --chown=ai:ai ai_service ./ai_service
USER ai
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TOKENIZERS_PARALLELISM=false HF_HUB_OFFLINE=1
EXPOSE 3004
CMD ["python", "-m", "uvicorn", "ai_service.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "3004", "--workers", "1", "--no-access-log"]
