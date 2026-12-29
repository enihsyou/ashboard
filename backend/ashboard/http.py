import gzip
import json
import logging
from collections.abc import Callable
from http.client import HTTPException
from importlib.metadata import version
from threading import Lock
from time import monotonic
from typing import Any
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from ashboard.constants import HTTP_TIMEOUT, SOURCE_COOLDOWN
from ashboard.metrics import upstream

log = logging.getLogger(__name__)
USER_AGENT = f"ashboard/{version('ashboard')}"
TRANSPORT_ERRORS = (OSError, EOFError, HTTPException)
PARSE_ERRORS = (
    ValueError,
    TypeError,
    KeyError,
    IndexError,
    AttributeError,
    OverflowError,
)


def get_json(url: str, *, referer: str | None = None) -> dict[str, Any]:
    request = Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    if referer:
        request.add_header("Referer", referer)
    with urlopen(request, timeout=HTTP_TIMEOUT) as response:
        if response.headers.get("Content-Encoding") == "gzip":
            with gzip.GzipFile(fileobj=response) as body:
                return json.load(body)
        return json.load(response)


class MirrorJsonClient:
    """One serialized mirror group and its independent transport cooldown."""

    def __init__(
        self,
        name: str,
        routes: tuple[str, ...],
        *,
        referer: str,
        retry_invalid: bool = False,
    ):
        self.name = name
        self.routes = routes
        self.referer = referer
        self.retry_invalid = retry_invalid
        self.cooldown_until = 0.0
        self._lock = Lock()

    def pause(self, key: str, reason: str) -> None:
        self.cooldown_until = monotonic() + SOURCE_COOLDOWN
        log.warning(
            "source=%s key=%s cooldown=%ds reason=%s",
            self.name,
            key,
            SOURCE_COOLDOWN,
            reason,
        )

    def read[T](
        self, key: str, path: str, parse: Callable[[dict[str, Any]], T]
    ) -> T | None:
        with self._lock:
            if monotonic() < self.cooldown_until:
                return None
            if self.cooldown_until:
                log.info("source=%s key=%s cooldown ended", self.name, key)
                self.cooldown_until = 0
            failed = 0
            for route in self.routes:
                try:
                    with upstream("eastmoney"):
                        payload = get_json(route + path, referer=self.referer)
                        return parse(payload)
                except TRANSPORT_ERRORS as error:
                    failed += 1
                    log.warning(
                        "source=%s key=%s mirror=%s transport=%r",
                        self.name,
                        key,
                        urlsplit(route).netloc,
                        error,
                    )
                except PARSE_ERRORS as error:
                    log.warning(
                        "source=%s key=%s mirror=%s invalid response: %r",
                        self.name,
                        key,
                        urlsplit(route).netloc,
                        error,
                    )
                    if not self.retry_invalid:
                        return None
            if failed == len(self.routes):
                self.pause(key, "all mirrors failed")
            return None


class SourceChain:
    """Serialize the primary and its fallback for feeds sharing a request budget."""

    def __init__(self, primary: str):
        self.primary = primary
        self._lock = Lock()

    def read[T](
        self,
        key: str,
        primary: Callable[[], T | None],
        fallback_name: str,
        fallback: Callable[[], T],
    ) -> T:
        with self._lock:
            value = primary()
            if value is not None:
                return value
            log.info("source=%s key=%s fallback=%s", self.primary, key, fallback_name)
            return fallback()
