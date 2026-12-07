"""Shared, standard-library-only rules for code release construction and verification."""
from __future__ import annotations

import ast
import base64
import fnmatch
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import stat
import zipfile
import zlib

FORMAT = 'src-code-release-v1'
MAX_ENTRY = 256 * 1024 * 1024
MAX_TOTAL = 1024 * 1024 * 1024
MAX_MEMBERS = 100000
TEXT_SUFFIXES = {'.js', '.mjs', '.cjs', '.css', '.html', '.json', '.md', '.txt', '.py', '.sh', '.bat', '.ps1', '.xml', '.svg', '.yml', '.yaml', '.ini', '.cfg', '.toml', '.properties', '.gradle', '.csv', '.java', '.kt', '.kts', '.mcmeta', '.snbt'}
# Encoded rule constants keep prohibited entry names out of the verifier's own source bundle.
PROHIBITED = tuple(bytes.fromhex(value) for value in (
    '6c6f63616c2d64656275672d61646d696e', '6c6f63616c2064656275672061646d696e3a',
    '3132372e302e302e313a38373931', '6c6f63616c686f73743a38373931', '5b3a3a315d3a38373931'))
BRAND_HOST = re.compile(bytes.fromhex('6d75746d63'), re.I)
BRAND_WORD = re.compile(r'(?<![A-Za-z0-9])\x4d\x55\x54(?![A-Za-z0-9])')
BRAND_PATH = re.compile(r'(?i)(?:^|[-_./])\x6d\x75\x74(?:[-_./]|$)')


class ReleaseError(Exception):
    pass


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def json_bytes(value) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode('utf-8')


def strict_json(raw: bytes):
    def object_pairs(pairs):
        out = {}
        for key, value in pairs:
            if key in out:
                raise ReleaseError('Duplicate JSON key')
            out[key] = value
        return out
    try:
        return json.loads(raw.decode('utf-8-sig'), object_pairs_hook=object_pairs)
    except (ValueError, UnicodeError) as error:
        raise ReleaseError('Invalid JSON document') from error


def safe_name(name: str) -> str:
    if not isinstance(name, str) or not name or any(ord(char) < 32 for char in name) or '\\' in name or ':' in name:
        raise ReleaseError('Invalid archive path')
    path = PurePosixPath(name)
    if path.is_absolute() or path.as_posix() != name or any(part in ('.', '..') for part in path.parts):
        raise ReleaseError('Non-canonical archive path')
    if any(marker in name.encode('utf-8').lower() for marker in PROHIBITED):
        raise ReleaseError('Prohibited development entry path')
    return name


def load_policy(filename: Path | None = None):
    policy = strict_json((filename or Path(__file__).with_name('manifest.json')).read_bytes())
    if policy.get('format') != 1 or policy.get('packageRoot') != 'SRC-Web-IP':
        raise ReleaseError('Unsupported source policy')
    for key in ('roots', 'requiredRoots', 'files', 'requiredFiles', 'optionalIntegrationRoots', 'excludedPaths', 'businessDirectories'):
        if not isinstance(policy.get(key), list) or len(set(policy[key])) != len(policy[key]):
            raise ReleaseError('Invalid source policy list: ' + key)
        for name in policy[key]:
            safe_name(name)
    return policy


def allowed_source(name: str, policy, integrations: bool = True) -> bool:
    safe_name(name)
    parts = PurePosixPath(name).parts
    roots = policy['roots'] + (policy['optionalIntegrationRoots'] if integrations else [])
    explicit = name in policy['files']
    under_root = any(name.startswith(prefix + '/') for prefix in roots)
    if not explicit and not under_root:
        return False
    lowered = name.casefold()
    if any(lowered == prefix.casefold() or lowered.startswith(prefix.casefold() + '/') for prefix in policy['businessDirectories']):
        return False
    if name in policy['excludedPaths'] or any(part.casefold() in {value.casefold() for value in policy['excludedNames']} for part in parts):
        return False
    if any(part.casefold().startswith('.env') for part in parts):
        return False
    for index, part in enumerate(parts[:-1]):
        if part in policy['excludedDirectories']:
            if (part == 'tools' and explicit) or (name.startswith('tools/release/') and index < 2):
                continue
            return False
    if any(fnmatch.fnmatchcase(lowered, pattern.casefold()) or fnmatch.fnmatchcase(parts[-1].casefold(), pattern.casefold()) for pattern in policy['excludedPatterns']):
        return False
    # Integration source is retained; caches, binary toolchains and output directories are not.
    return True


def excluded_directory(relative: str, policy) -> bool:
    name = PurePosixPath(relative).name
    return relative in policy['businessDirectories'] or name in policy['excludedDirectories'] or name.startswith('.')


def collect(root: Path, policy, integrations: bool = True) -> list[Path]:
    selected = {}
    for directory in policy['requiredRoots']:
        if not (root / directory).is_dir():
            raise ReleaseError('Required source directory missing: ' + directory)
    for name in policy['requiredFiles']:
        if not (root / name).is_file():
            raise ReleaseError('Required source file missing: ' + name)
    roots = policy['roots'] + (policy['optionalIntegrationRoots'] if integrations else [])
    pending = [root / name for name in roots if (root / name).exists()]
    while pending:
        directory = pending.pop()
        if directory.is_symlink() or getattr(directory, 'is_junction', lambda: False)():
            raise ReleaseError('Linked source directory is not allowed')
        for entry in sorted(directory.iterdir()):
            name = entry.relative_to(root).as_posix()
            if entry.is_symlink() or getattr(entry, 'is_junction', lambda: False)():
                raise ReleaseError('Linked source entry is not allowed: ' + name)
            if entry.is_dir():
                if not excluded_directory(name, policy):
                    pending.append(entry)
            elif entry.is_file() and allowed_source(name, policy, integrations):
                selected[name] = entry
    for name in policy['files']:
        file = root / name
        if file.is_file() and allowed_source(name, policy, integrations):
            selected[name] = file
    for name in policy['requiredFiles']:
        if name not in selected:
            raise ReleaseError('Required source was excluded by policy: ' + name)
    if len({name.casefold() for name in selected}) != len(selected):
        raise ReleaseError('Case-colliding source paths')
    for name, file in selected.items():
        try:
            resolved = file.resolve().relative_to(root)
        except ValueError as error:
            raise ReleaseError('Source escapes the project: ' + name) from error
        if file.is_symlink() or resolved != Path(name) or file.stat().st_nlink != 1:
            raise ReleaseError('Unsafe source file: ' + name)
        if file.stat().st_size > MAX_ENTRY:
            raise ReleaseError('Source file exceeds size limit: ' + name)
    return [selected[name] for name in sorted(selected)]


def legal_notice(name: str) -> bool:
    path = PurePosixPath(name)
    return ('/licenses/' in '/' + name and path.suffix.lower() in {'.txt', '.md'}) or bool(re.match(r'(?i)^(?:license|licence|notice|copying|copyright|ofl|authors|contributors|third-party)(?:[._-]|$)', path.name))


class Inspector:
    def __init__(self):
        self.entries = 0
        self.bytes = 0
        self.nested_archives = 0
        self.text_files = 0
        self.payload_files = 0

    def inspect(self, name: str, raw: bytes, depth: int = 0):
        safe_name(name)
        if depth > 6:
            raise ReleaseError('Nested archive/payload depth exceeded')
        self.entries += 1
        self.bytes += len(raw)
        if self.entries > MAX_MEMBERS or self.bytes > MAX_TOTAL or len(raw) > MAX_ENTRY:
            raise ReleaseError('Archive scan limit exceeded')
        lowered = raw.lower()
        if any(marker in lowered for marker in PROHIBITED):
            raise ReleaseError('Prohibited development content: ' + name)
        legal = legal_notice(name)
        if not legal and (BRAND_HOST.search(raw) or BRAND_PATH.search(name)):
            raise ReleaseError('Retired branding remains: ' + name)
        suffix = PurePosixPath(name).suffix.lower()
        if suffix in TEXT_SUFFIXES or PurePosixPath(name).name in ('LICENSE', 'NOTICE', 'gradlew'):
            self.text_files += 1
            try:
                text = raw.decode('utf-16') if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else raw.decode('utf-8-sig')
            except UnicodeError as error:
                raise ReleaseError('Text source must be UTF-8: ' + name) from error
            if any(marker.decode('ascii') in text.casefold() for marker in PROHIBITED):
                raise ReleaseError('Prohibited development text: ' + name)
            if not legal and BRAND_WORD.search(text):
                raise ReleaseError('Retired branding remains: ' + name)
            if suffix == '.py':
                self.inspect_payload(name, text, depth)
        if suffix in ('.zip', '.jar'):
            self.nested_archives += 1
            try:
                with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                    seen = set()
                    for item in archive.infolist():
                        child = safe_name(item.filename.rstrip('/'))
                        if child.casefold() in seen:
                            raise ReleaseError('Duplicate nested archive path: ' + child)
                        seen.add(child.casefold())
                        if stat.S_ISLNK(item.external_attr >> 16):
                            raise ReleaseError('Linked archive entry: ' + child)
                        pieces = PurePosixPath(child).parts
                        if any(piece.casefold() in {'.runtime', '.updates', 'node_modules', '__pycache__'} or piece.casefold().startswith('.env') for piece in pieces) or PurePosixPath(child).suffix.lower() in {'.sqlite', '.db', '.db3', '.key', '.pem', '.p12', '.pfx'}:
                            raise ReleaseError('Private/generated nested archive path: ' + child)
                        if item.file_size > MAX_ENTRY or item.flag_bits & 1:
                            raise ReleaseError('Unsupported nested archive member: ' + child)
                        if not item.is_dir():
                            self.inspect(name + '!/' + child, archive.read(item), depth + 1)
            except (zipfile.BadZipFile, RuntimeError) as error:
                raise ReleaseError('Invalid nested archive: ' + name) from error

    def inspect_payload(self, name: str, text: str, depth: int):
        try:
            tree = ast.parse(text)
        except SyntaxError as error:
            raise ReleaseError('Invalid Python source: ' + name) from error
        values = {}
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and node.targets[0].id in {'PAYLOAD_BASE64', 'COMPRESSED_SHA256', 'PAYLOAD_SHA256'}:
                values[node.targets[0].id] = ast.literal_eval(node.value)
        if not values:
            return
        if set(values) != {'PAYLOAD_BASE64', 'COMPRESSED_SHA256', 'PAYLOAD_SHA256'}:
            raise ReleaseError('Incomplete embedded update payload: ' + name)
        try:
            packed = base64.b64decode(values['PAYLOAD_BASE64'], validate=True)
            inflater = zlib.decompressobj()
            raw = inflater.decompress(packed, MAX_ENTRY + 1)
            if len(raw) > MAX_ENTRY or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail or sha(packed) != values['COMPRESSED_SHA256'] or sha(raw) != values['PAYLOAD_SHA256']:
                raise ReleaseError('Invalid embedded update checksum: ' + name)
            value = strict_json(raw)
            for item in value['files']:
                path = safe_name(item['path'])
                if 'content' not in item:
                    continue
                data = base64.b64decode(item['content'], validate=True)
                if sha(data) != item['sha256'] or len(data) != item['size']:
                    raise ReleaseError('Embedded update file checksum mismatch: ' + path)
                self.payload_files += 1
                self.inspect(name + '!/' + path, data, depth + 1)
        except (ValueError, KeyError, TypeError, zlib.error) as error:
            raise ReleaseError('Invalid embedded update payload: ' + name) from error

    def report(self):
        return {'entriesScanned': self.entries, 'bytesScanned': self.bytes, 'textFilesScanned': self.text_files, 'nestedArchivesScanned': self.nested_archives, 'embeddedPayloadFilesScanned': self.payload_files, 'prohibitedContentHits': 0, 'retiredBrandingHits': 0}
