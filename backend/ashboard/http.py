import gzip
import json
from importlib.metadata import version
from typing import Any
from urllib.request import Request, urlopen

from ashboard.constants import HTTP_TIMEOUT

USER_AGENT = f"ashboard/{version('ashboard')}"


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
