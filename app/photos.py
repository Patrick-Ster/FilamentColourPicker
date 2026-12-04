"""Foto's van samples: verkleinen, opslaan en verwijderen (spec §5)."""

from __future__ import annotations

import io
import re
import secrets
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_SIDE = 1200
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
JPEG_QUALITY = 85
NAME_RE = re.compile(r"^F\d{3}-[0-9a-f]{8}\.jpg$")

# Grens tegen "decompression bombs" (een klein bestand dat een gigantische afbeelding is).
Image.MAX_IMAGE_PIXELS = 60_000_000


class PhotoError(ValueError):
    pass


def process(data: bytes) -> bytes:
    """Draai volgens EXIF, verklein tot max. 1200 px en sla op als JPEG (zonder EXIF/GPS)."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise PhotoError("Foto is groter dan 20 MB")
    try:
        with Image.open(io.BytesIO(data)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                # Transparantie op een witte achtergrond in plaats van zwart.
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.getchannel("A"))
                img = bg
            img.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            img.convert("RGB").save(out, "JPEG", quality=JPEG_QUALITY, optimize=True, progressive=True)
            return out.getvalue()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as exc:
        raise PhotoError("Onbekend of beschadigd afbeeldingsbestand (gebruik JPEG, PNG of WebP)") from exc


def new_name(fid: str) -> str:
    # Willekeurig achtervoegsel: een nieuwe foto krijgt een nieuwe URL, dus geen oude foto uit de cache.
    return f"{fid}-{secrets.token_hex(4)}.jpg"


def safe_path(photos_dir: Path, name: str) -> Path | None:
    if not NAME_RE.match(name):
        return None
    return photos_dir / name


def remove(photos_dir: Path, name: str | None) -> None:
    if name:
        path = safe_path(photos_dir, Path(name).name)
        if path:
            path.unlink(missing_ok=True)
