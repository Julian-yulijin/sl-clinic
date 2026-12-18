import logging
import time

from signclinic.config import Settings
from signclinic.correction.interfaces import Corrector, MockCorrector
from signclinic.db.store import Store
from signclinic.recognition.interfaces import Recognizer
from signclinic.recognition.mock import MockRecognizer
from signclinic.recognition.remote import RemoteRecognizer, TranslationError

logger = logging.getLogger(__name__)


def process_one(
    store: Store, recognizer: Recognizer, corrector: Corrector | None, *, source: str | None = None
):
    job = store.claim(source)
    if job is None:
        return False
    clip_id, sample = job
    try:
        recognized = recognizer.recognize(sample)
        if corrector is None:
            store.update_clip(
                clip_id,
                status="completed",
                raw_text=recognized.raw_text,
                model_version=recognized.model_version,
                inference_ms=recognized.inference_ms,
                review_flags=list(recognized.review_flags),
            )
            return True
        store.update_clip(
            clip_id,
            status="correcting",
            raw_text=recognized.raw_text,
            review_flags=list(recognized.review_flags),
        )
        try:
            corrected = corrector.correct(recognized)
            text = corrected.corrected_text
            flags = list(dict.fromkeys((*recognized.review_flags, *corrected.review_flags)))
        except Exception:
            logger.exception("Correction failed for clip %s", clip_id)
            text = recognized.raw_text
            flags = list(dict.fromkeys((*recognized.review_flags, "correction_failed")))
        store.update_clip(clip_id, status="completed", corrected_text=text, review_flags=flags)
    except TranslationError as error:
        logger.warning("Translation failed for clip %s: %s", clip_id, error)
        store.update_clip(clip_id, status="failed", error=str(error))
    except Exception:
        logger.exception("Recognition failed for clip %s", clip_id)
        store.update_clip(clip_id, status="failed", error="识别处理失败，请重新录制")
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    settings = Settings()
    live = settings.pipeline_mode == "live"
    recognizer = RemoteRecognizer(settings) if live else MockRecognizer()
    corrector = None if live else MockCorrector()
    store = Store(settings.database_url)
    try:
        with store.worker_lock(settings.pipeline_mode):
            if live:
                logger.info("Live worker ready for whole recordings")
            else:
                logger.info("Mock worker ready; no external model is called")
            while True:
                if not process_one(store, recognizer, corrector, source=settings.pipeline_mode):
                    time.sleep(settings.poll_seconds)
    except KeyboardInterrupt:
        logger.info("Worker stopped")
    finally:
        store.close()


if __name__ == "__main__":
    main()
