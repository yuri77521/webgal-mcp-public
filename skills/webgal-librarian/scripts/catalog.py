"""Storage primitives for the editable WebGAL catalog."""
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path, PureWindowsPath
import stat
import tempfile

HEADER = "# WebGAL 素材分册\n\n<!-- webgal-librarian book v2 -->\n"
MANIFEST = "# WebGAL 素材库\n\n<!-- webgal-librarian v2 -->\n"
CATALOG = "catalog"
GENERAL = "_通用"

FIELDS = ("名称", "类型", "描述", "标签", "来源", "授权")
IMAGES = {".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".bmp"}
AUDIO = {".ogg", ".mp3", ".wav", ".m4a", ".flac", ".aac", ".opus", ".weba"}
MEDIA = {"image": IMAGES, "audio": AUDIO}
CATEGORY_CONFIG = ".webgal-categories.json"
CATEGORIES = {
    "背景": {"bg", "background", "backgrounds", "背景"},
    "立绘": {"figure", "figures", "portrait", "portraits", "立绘", "立繪"},
    "BGM": {"bgm", "music", "音乐", "音樂", "配乐", "配樂"},
    "音效": {"se", "sfx", "soundeffect", "soundeffects", "音效", "効果音"},
    "Live2D": {"live2d", "live2D"},
}
UNKNOWN = "未知"


def linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def check_key(key):
    if (not key or any(part in {"", ".", ".."} for part in key.split("/"))
            or "\\" in key or any(ord(ch) < 32 for ch in key)
            or PureWindowsPath(key).drive or (os.name == "nt" and ":" in key)):
        raise ValueError(f"无效的库内相对路径 {key!r}")


def group_name(value):
    check_key(value)
    if ("/" in value or any(c in '<>:"|?*' for c in value)
            or value.endswith((" ", ".")) or PureWindowsPath(value).is_reserved()):
        raise ValueError("分组名须是可用的单个文件名")
    return value


@dataclass(frozen=True)
class CustomCategory:
    media: str
    directories: tuple[str, ...]


def load_categories(root):
    raw = read_index(root / CATEGORY_CONFIG)
    if raw is None:
        return {}

    def unique_fields(pairs):
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError("配置有重复键")
        return fields

    try:
        data = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_fields)
        if not isinstance(data, dict):
            raise ValueError("须用类别名称作为 JSON 对象的键")
        names = {kind.casefold() for kind in CATEGORIES}
        routes = set()
        custom = {}
        for name, rule in data.items():
            group_name(name)
            if name != name.strip() or name.casefold() in names:
                raise ValueError(f"类别名有首尾空白或与已有类别重名：{name!r}")
            if not isinstance(rule, dict) or rule.keys() != {"media", "directories"}:
                raise ValueError(f"{name} 须指定 media 和 directories")
            media, directories = rule["media"], rule["directories"]
            if media not in ("image", "audio") or not isinstance(directories, list) or not directories:
                raise ValueError(f"{name} 的 media 须为 image 或 audio，directories 须为非空列表")
            for directory in directories:
                if not isinstance(directory, str):
                    raise ValueError(f"{name} 的目录须为字符串")
                check_key(directory)
                folded = directory.casefold()
                if folded.split("/")[0] == CATALOG or ".git" in folded.split("/"):
                    raise ValueError(f"不可归类索引或 Git 目录：{directory}")
                route = (media, folded)
                if route in routes:
                    raise ValueError(f"同种媒体的目录规则重复：{directory}")
                routes.add(route)
            names.add(name.casefold())
            custom[name] = CustomCategory(media, tuple(directories))
        return custom
    except ValueError as error:
        raise ValueError(f"{CATEGORY_CONFIG}: {error}") from error


def custom_route(key, custom):
    suffix = Path(key).suffix.casefold()
    return max(((kind, directory) for kind, rule in custom.items()
                if suffix in MEDIA[rule.media]
                for directory in rule.directories if key.startswith(directory + "/")),
               key=lambda route: len(route[1]), default=None)


def category(key):
    path = Path(key)
    image = path.suffix.lower() in IMAGES
    choices = ("背景", "立绘") if image else ("BGM", "音效")
    for part in reversed(path.parent.parts):
        for choice in choices:
            if part.casefold() in CATEGORIES[choice]:
                return choice
    return "图片待分类" if image else "音频待分类"


def discover(root, excluded=None):
    excluded = excluded or set()

    def visit(directory):
        for path in sorted(directory.iterdir(), key=lambda p: p.name):
            if linked(path):
                continue
            if path.is_dir():
                if path.name != ".git" and path != root / CATALOG:
                    yield from visit(path)
            elif path.is_file() and path.suffix.lower() in IMAGES | AUDIO:
                key = path.relative_to(root).as_posix()
                check_key(key)
                if key not in excluded:
                    yield key

    return set(visit(root))


def readable(root, key, names):
    path = root
    try:
        for part in key.split("/"):
            # Case-only renames can leave the old spelling openable on Windows.
            if path not in names:
                names[path] = {entry.name for entry in path.iterdir()}
            if part not in names[path]:
                return False
            path = path / part
            if linked(path):
                return False
        if path.is_file():
            with path.open("rb") as media:
                media.read(1)
            return True
    except (FileNotFoundError, NotADirectoryError, PermissionError):
        pass
    return False


def read_index(path):
    try:
        if linked(path) or not path.is_file():
            raise ValueError(f"{path.name} 必须是普通文件")
        return path.read_bytes()
    except FileNotFoundError:
        return None


def parse(raw):
    text = HEADER if raw is None else raw.decode("utf-8-sig")
    if not text.replace("\r\n", "\n").startswith(HEADER):
        raise ValueError("素材分册格式不符，请核对文件")
    lines = text.splitlines(keepends=True)
    rows = {}
    row = None
    for number, line in enumerate(lines):
        value = line.rstrip("\r\n")
        if value.startswith("## "):
            key = value[3:]
            check_key(key)
            if key in rows:
                raise ValueError(f"重复路径 {key}，请核对两条记录的手动注记")
            row = rows[key] = {}
        elif row is not None and value.startswith("- "):
            field, sep, content = value[2:].partition(":")
            if sep and field in FIELDS:
                if field in row:
                    raise ValueError(f"{key} 的 {field} 栏重复")
                row[field] = (number, content.removeprefix(" "))
    for key, row in rows.items():
        if row.keys() != set(FIELDS):
            raise ValueError(f"{key} 缺少字段 {', '.join(set(FIELDS) - row.keys())}")
    return lines, rows


@contextmanager
def writing(root):
    lock = root / ".webgal-librarian.lock"
    try:
        lock.mkdir()
    except FileExistsError:
        raise ValueError("素材库有写入锁。请等待当前操作结束；若上次中断，先检查锁的归属。") from None
    try:
        yield
    finally:
        lock.rmdir()


def save(path, original, text):
    data = text.encode("utf-8")
    if original and original.startswith(b"\xef\xbb\xbf"):
        data = b"\xef\xbb\xbf" + data
    if data == original:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as staged:
        temp = Path(staged.name)
    try:
        temp.write_bytes(data)
        if read_index(path) != original:
            raise ValueError(f"{path.name} 同时被编辑，请重新读取后重试")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
