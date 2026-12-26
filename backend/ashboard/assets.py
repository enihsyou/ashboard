from os import environ
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

router = APIRouter(include_in_schema=False)

dist = Path(
    environ.get("ASHBOARD_WEB_DIST", Path(__file__).resolve().parents[2] / "web/dist")
)
if dist.is_dir():
    router.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @router.get("/")
    async def dashboard() -> FileResponse:
        return FileResponse(dist / "index.html")

    @router.api_route("/favicon.ico", methods=["GET", "HEAD"])
    async def favicon() -> FileResponse:
        return FileResponse(dist / "favicon.ico", media_type="image/x-icon")

    @router.api_route("/apple-touch-icon.png", methods=["GET", "HEAD"])
    async def apple_touch_icon() -> FileResponse:
        return FileResponse(dist / "apple-touch-icon.png", media_type="image/png")
