"""Transfer only older days when the browser has the exact recent suffix."""

import gzip
from hashlib import sha256
from re import fullmatch

from fastapi import Response

from ashboard.models import PriceDay


def accepts_gzip(header: str) -> bool:
    """检查请求是否明确接受 gzip，忽略通配符并排除权重为零的声明。"""
    for item in header.lower().split(","):
        coding, _, options = item.strip().partition(";")
        if coding.strip() == "gzip":
            return not fullmatch(r"\s*q\s*=\s*0(?:\.0*)?\s*", options)
    return False


def version(days: list[bytes]) -> str:
    digest = sha256()
    for day in days:
        digest.update(day)
    return f"{len(days)}-{digest.hexdigest()}"


def profile_response(rows: list[PriceDay], base: str, encoding: str) -> Response:
    """按从旧到新的顺序传入分价数据，仅当客户端版本匹配整个近期后缀时省略这些天。"""
    days = [row.model_dump_json().encode() for row in rows]
    headers = {
        "Cache-Control": "no-store",
        "Vary": "Accept-Encoding",
        "X-Profile-Version": version(days),
    }
    # Never splice by count alone. A new close, corrected or recovered day
    # changes the suffix and requires a full snapshot.
    if match := fullmatch(r"([1-9][0-9]?)-[0-9a-f]{64}", base):
        count = int(match[1])
        if count <= len(days) and version(days[-count:]) == base:
            headers["X-Profile-Base"] = base
            days = days[:-count]
    body = b"[" + b",".join(days) + b"]"
    if len(body) >= 1024 and accepts_gzip(encoding):
        body = gzip.compress(body, compresslevel=1)
        headers["Content-Encoding"] = "gzip"
    return Response(body, media_type="application/json", headers=headers)
